"""Timeline: dựng từ kịch bản, sửa, vẽ khung và xuất MP4 thật."""
import os
import subprocess
import time
from pathlib import Path

import cv2
import numpy as np
import pytest

from pydantic import TypeAdapter

from app import compose, media, resources
from app import timeline as tl
from app.content import SceneList, Silence
from app.db import Database
from app.edits import Edit, EditError, apply
from app.matching import make_plan
from conftest import ffmpeg, new_project, upload, wait_done
from test_content import fill, scene, talk

META = {"duration": 30.0, "width": 1080, "height": 1920}


@pytest.fixture(scope="session")
def models(tmp_path_factory):
    folder = Path(os.environ.get("AVE_TEST_RESOURCES") or tmp_path_factory.mktemp("models"))
    resources.ensure(folder, resources.render_files(), "")
    return folder


def edit(timeline, scenes=None, **op):
    return apply(timeline, TypeAdapter(Edit).validate_python(op), scenes or {})


def sample(models, transcript=None, clips=None, faces=lambda a, b: None, cut=True, titles=True, ratio="9:16", dna=None):
    transcript = transcript or talk("Chào mọi người đến xem nhà.", "Đây là phòng khách rất rộng rãi.", "Giá chỉ 6 tỷ 8 thôi nha.", "Cảm ơn mọi người.")
    clips = {"nha": [scene("s1", "living", 2, 9)]} if clips is None else clips
    return tl.build(make_plan(transcript, clips, {}), transcript, "dan", META, ratio, dna, cut, titles, compose.Layout(models), faces)


HEAD = (0.42, 0.35, 0.58, 0.47)


def test_build_covers_everything_and_keeps_lips_in_sync(models):
    transcript = talk("Chào mọi người đến xem nhà.", "Đây là phòng khách rất rộng rãi.", "Giá chỉ 6 tỷ 8 thôi nha.", "Cảm ơn mọi người.")
    gap = transcript.phrases[1].start, transcript.phrases[2].start
    transcript.silences = [Silence(start=transcript.phrases[0].end, end=gap[0]), Silence(start=transcript.phrases[1].end, end=gap[1])]
    for s in transcript.silences:
        assert s.end - s.start >= 0.5
    built = sample(models, transcript)
    whole = sample(models, transcript, cut=False)
    assert built.duration < whole.duration - 0.3
    assert len(whole.speech) == 1
    for t in (built, whole):
        for clip in (c for c in t.clips if c.source == "dan"):  # hình người dẫn khớp đúng khúc tiếng đang phát
            part = next(p for p in t.speech if p.start - 1e-3 <= clip.start and clip.end <= p.end + 1e-3)
            assert clip.source_start - part.source_start == pytest.approx(clip.start - part.start, abs=2e-3)
    # Không từ nào bị cắt mất khi bỏ khoảng lặng.
    for word in (w for p in transcript.phrases for w in p.words):
        assert any(p.source_start <= word.start and word.end <= p.source_start + p.end - p.start + 0.02 for p in built.speech)
    shown = " ".join(w.text for t in sorted(built.texts, key=lambda t: t.words[0].start) for w in t.words).lower()
    assert shown == "chào mọi người đến xem nhà đây là phòng khách rất rộng rãi giá chỉ 6 tỷ 8 thôi nha cảm ơn mọi người"


def test_text_avoids_face_and_big_title_goes_behind(models):
    layout = compose.Layout(models)
    for face in (HEAD, (0.3, 0.5, 0.7, 0.68), (0.2, 0.55, 0.8, 0.79)):
        built = sample(models, clips={}, faces=lambda a, b: face)
        for text in (t for t in built.texts if t.layer == "front"):
            w, h = layout.extent(built, text)
            box = tl.face_box(built, text.start, text.end, lambda a, b: face)
            assert text.y + h / 2 <= box[1] or text.y - h / 2 >= box[3]
            assert text.y - h / 2 >= tl.SAFE[1] - 1e-3 and text.y + h / 2 <= tl.SAFE[3] + 1e-3
            assert text.x - w / 2 >= tl.SAFE[0] - 1e-3 and text.x + w / 2 <= tl.SAFE[2] + 1e-3
    built = sample(models, clips={}, faces=lambda a, b: HEAD)
    titles = [t for t in built.texts if t.layer == "behind_person"]
    for t in titles:
        assert any(c.source == "dan" and c.start <= t.start and t.end <= c.end + 1e-3 for c in built.clips)
    assert "6 TỶ 8" in [" ".join(w.text for w in t.words) for t in titles]
    assert not [t for t in sample(models, clips={}).texts if t.layer == "behind_person"]  # không thấy mặt thì không dùng


@pytest.mark.parametrize("text, topic, marked", [
    ("Giá bán chỉ 6 tỷ 8, sổ hồng riêng", "price", "6 tỷ 8"),
    ("Căn nhà ở quận Bình Thạnh rất đẹp", "talk", "quận Bình Thạnh"),
    ("Nhà ở Quận 7 nha", "talk", "Quận 7"),
    ("Bước vào là phòng khách rộng", "living", "phòng khách"),
    ("Giá năm tỷ rưỡi thôi", "price", "năm tỷ rưỡi"),
    ("Chào mọi người", "hook", None),
])
def test_emphasis(text, topic, marked):
    span = tl.emphasis(text, topic)
    assert (text[slice(*span)] if span else None) == marked


def test_edits(models):
    scenes = {("nha", "s1"): scene("s1", "living", 2, 9), ("nha", "s2"): scene("s2", "kitchen", 0, 0.5)}
    built = sample(models, cut=False)
    house = next(c for c in built.clips if c.source == "nha")
    first = built.texts[0]

    renamed = edit(built, op="edit_text", id=first.id, text="Xin chào")
    assert [w.text for w in renamed.texts[0].words] == ["Xin", "chào"] and built.texts[0] == first
    moved = edit(built, op="edit_text", id=first.id, start=first.start + 1, end=first.end + 1)
    assert next(t for t in moved.texts if t.id == first.id).words[0].start == pytest.approx(first.words[0].start + 1)
    added = edit(built, op="add_text", text="Nhà mới xây", start=1, end=3)
    assert len(added.texts) == len(built.texts) + 1
    assert len(edit(built, op="delete_text", id=first.id).texts) == len(built.texts) - 1

    back = edit(built, op="set_clip", id=house.id, choice="presenter")
    clip = next(c for c in back.clips if c.id == house.id)
    assert (clip.source, clip.source_start) == ("dan", pytest.approx(clip.start, abs=2e-3))
    again = edit(back, scenes, op="set_clip", id=house.id, choice="nha:s1")
    assert next(c for c in again.clips if c.id == house.id).source == "nha"
    later = edit(built, scenes, op="move_cut", id=house.id, start=house.start + 0.5)
    clip = next(c for c in later.clips if c.id == house.id)
    assert clip.source_start == pytest.approx(house.source_start + 0.5, abs=0.02)
    split = edit(built, op="split_clip", at=house.start + 1)
    assert len(split.clips) == len(built.clips) + 1
    assert edit(built, op="set_transition", id=house.id, kind="flash").clips != built.clips
    for bad in (dict(op="edit_text", id="khong-co", text="a"), dict(op="set_clip", id=house.id, choice="nha:s2"),
                dict(op="set_transition", id=built.clips[0].id, kind="blur"), dict(op="split_clip", at=0.05),
                dict(op="edit_text", id=first.id, start=5, end=5), dict(op="edit_text", id=first.id, style="la"),
                dict(op="move_cut", id=house.id, start=house.end - 0.05)):
        with pytest.raises(EditError):
            edit(built, scenes, **bad)


@pytest.mark.parametrize("ratio", list(tl.SIZES))
def test_long_words_fit_every_ratio(models, ratio):
    built = sample(models, ratio=ratio)
    built = edit(built, op="edit_text", id=built.texts[0].id, text="Nghiêngnghiêngnghiêngnghiêngnghiêng", scale=3)
    w, _ = compose.Layout(models).extent(built, built.texts[0])
    assert w <= compose.MAX_WIDTH + 0.01


def test_drawn_text_matches_style(models):
    """Vẽ thật trên nền xám rồi đo: đúng màu, đúng tâm, đủ dấu tiếng Việt, bị người che."""
    built = sample(models, clips={})
    built = edit(built, op="edit_text", id=built.texts[0].id, text="PHỐ ĐẸP", x=0.5, y=0.3, scale=2)
    text = built.texts[0]
    composer = compose.Composer(built, {}, (540, 960), models)
    frame = np.full((960, 540, 3), 90, np.uint8)
    composer._text(frame, text, text.end - 0.1, None)
    ink = frame.min(2) > 200
    ys, xs = np.nonzero(ink)
    assert abs((xs.min() + xs.max()) / 2 - 270) < 5 and abs((ys.min() + ys.max()) / 2 - 288) < 20
    keep = np.zeros((960, 540), np.float32)
    keep[:, :270] = 1
    half = np.full((960, 540, 3), 90, np.uint8)
    composer._text(half, text, text.end - 0.1, keep)
    assert not (half[:, :268].min(2) > 200).any() and (half[:, 272:].min(2) > 200).any()


def probe_frame(path, t):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", path, "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"],
                         capture_output=True, check=True).stdout
    return cv2.imdecode(np.frombuffer(raw, np.uint8), 1)


def test_export_through_the_app(client, settings, models, tmp_path):
    """Dựng, xem khung, sửa, hoàn tác, xuất. Người dẫn nền xanh dương + tiếng bíp mỗi giây; căn nhà nền đỏ."""
    settings.resources_dir.symlink_to(models)
    ffmpeg("-f", "lavfi", "-i", "color=c=0x2040c0:s=540x960:r=25:d=14", "-f", "lavfi", "-i", "sine=1000:d=14,volume='if(lt(mod(t,1),0.1),1,0)':eval=frame",
           "-pix_fmt", "yuv420p", "-c:a", "aac", tmp_path / "dan.mp4")
    ffmpeg("-f", "lavfi", "-i", "color=c=0xc02020:s=960x540:r=30:d=9", "-pix_fmt", "yuv420p", tmp_path / "nha.mp4")
    pid = new_project(client)
    speaker = upload(client, pid, tmp_path / "dan.mp4", "presenter").json()["id"]
    house = upload(client, pid, tmp_path / "nha.mp4").json()["id"]
    wait_done(client, pid)
    url = f"/api/projects/{pid}/timeline"
    assert client.post(f"{url}/build", json={}).status_code == 409
    db = Database(settings.db_path)
    fill(client, db, speaker, talk("Chào mọi người đến xem nhà.", "Đây là phòng khách rất rộng rãi.", "Giá chỉ 6 tỷ 8 thôi nha.", "Cảm ơn mọi người."))
    fill(client, db, house, SceneList(scenes=[scene("s1", "living", 1, 9)]))

    def finish(kind):
        for _ in range(600):
            state = client.get(url).json()
            row = next((r for r in state["renders"] if r["kind"] == kind), None)
            if row is None or row["status"] in ("ready", "failed"):
                assert row is None or row["status"] == "ready", row
                return state, row
            time.sleep(0.1)
        raise AssertionError("quá lâu")
    client.post(f"{url}/build", json={"cut_silences": False})
    state, _ = finish("build")
    assert state["version"] == 1 and state["undo"] is None
    clip = next(c for c in state["timeline"]["clips"] if c["source"] == house)

    def corner(image):
        return image[20:60, 20:60].reshape(-1, 3).mean(0)
    shown = cv2.imdecode(np.frombuffer(client.get(f"{url}/frame", params={"t": clip["start"] + 1}).content, np.uint8), 1)
    assert shown.shape[:2] == (960, 540) and np.abs(corner(shown) - (0x20, 0x20, 0xC0)).max() < 12

    edited = client.post(f"{url}/edit", json={"version": 1, "edit": {"op": "set_clip", "id": clip["id"], "choice": "presenter"}}).json()
    assert edited["version"] == 2 and edited["undo"] == "Đổi hình"
    stale = {"version": 1, "edit": {"op": "delete_text", "id": "t1"}}
    assert client.post(f"{url}/edit", json=stale).status_code == 409
    assert client.post(f"{url}/undo").json()["timeline"] == state["timeline"]
    assert client.post(f"{url}/undo").status_code == 409
    assert client.post(f"{url}/redo").json()["version"] == 2
    client.post(f"{url}/undo")

    client.post(f"/api/projects/{pid}/renders", json={"kind": "export"})
    state, row = finish("export")
    assert row["version"] == 1
    got = client.get(f"/api/renders/{row['id']}/file", params={"download": True})
    assert "attachment" in got.headers["content-disposition"]
    (tmp_path / "out.mp4").write_bytes(got.content)
    info = media.probe(tmp_path / "out.mp4")
    assert (info["width"], info["height"], info["fps"], info["video_codec"], info["audio_codec"]) == (1080, 1920, 30, "h264", "aac")
    assert info["duration"] == pytest.approx(state["timeline"]["duration"], abs=0.05)
    assert np.abs(corner(probe_frame(tmp_path / "out.mp4", clip["start"] + 1)) - (0x20, 0x20, 0xC0)).max() < 12
    assert np.abs(corner(probe_frame(tmp_path / "out.mp4", 0.5)) - (0xC0, 0x40, 0x20)).max() < 12
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", tmp_path / "out.mp4", "-ac", "1", "-ar", "8000", "-f", "f32le", "-"], capture_output=True).stdout
    loud = np.abs(np.frombuffer(pcm, np.float32)) > 0.03
    starts = [i / 8000 for i in np.nonzero(loud)[0] if not loud[max(0, i - 2000):i].any()]
    assert len(starts) >= 5 and all(abs(s - round(s)) < 0.05 for s in starts)  # tiếng không trôi

    client.delete(f"/api/assets/{house}")  # mất clip thì đoạn đó về người dẫn
    after = client.get(url).json()
    assert {c["source"] for c in after["timeline"]["clips"]} == {speaker} and after["renders"][0]["version"] is None
    client.delete(f"/api/renders/{row['id']}")
    assert not list((settings.project_dir(pid) / "renders").iterdir())


def test_hdr_becomes_normal_colour(tmp_path):
    ffmpeg("-f", "lavfi", "-i", "color=c=gray:s=320x180:r=10:d=1", "-vf",
           "format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=arib-std-b67:colorspace=bt2020nc", "-c:v", "libx265", "-x265-params",
           "log-level=none:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc", tmp_path / "hdr.mp4")
    meta = media.probe(tmp_path / "hdr.mp4")
    assert meta["hdr"] and media.tone_map(meta)
    with compose.Reader(tmp_path / "hdr.mp4", meta, 0, (180, 320), 10) as reader:
        frame = reader.next()
    b, g, r = frame.reshape(-1, 3).mean(0)
    assert max(b, g, r) - min(b, g, r) < 6 and 90 < g < 200
