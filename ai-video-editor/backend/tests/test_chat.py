"""Chat: hiểu câu tiếng Việt và thực hiện đúng trên timeline."""
import json
import time

import pytest

from app import compose
from app import timeline as tl
from app.assistant import NotUnderstood, understand
from app.commands import Command, CommandError, Context, run
from app.content import SceneList, Silence
from app.db import Database
from app.matching import make_plan
from chat_cases import CASES
from conftest import ffmpeg, new_project, upload, wait_done
from test_content import fill, scene, talk
from test_timeline import HEAD, META, models  # noqa: F401

ON_SCREEN = ["Chào mọi người", "một căn nhà phố", "QUẬN BÌNH THẠNH", "mặt tiền nhà rộng", "hẻm xe hơi", "là phòng khách rộng rãi", "thoáng mát",
             "bếp đầy đủ", "PHÒNG NGỦ", "phòng tắm được ốp", "giá bán chỉ", "6 TỶ 8", "SỔ HỒNG", "pháp lý rõ ràng", "LIÊN HỆ"]


@pytest.mark.parametrize("sentence, expected", CASES)
def test_understanding(sentence, expected):
    if expected[0]["do"] == "unsupported":
        with pytest.raises(NotUnderstood):
            understand(sentence, ON_SCREEN, 4, False)
        return
    got = [c.model_dump(exclude_none=True) for c in understand(sentence, ON_SCREEN, 4, False)]
    for g, e in zip(got, expected):
        if g["do"] in ("undo", "redo", "export", "preview"):
            g.pop("where")
        if "where" in e:
            g["where"], e = g["where"].lower(), e | {"where": e["where"].lower()}
        assert g == e
    assert len(got) == len(expected)


LINES = ["Chào mọi người đến xem nhà.", "Đây là phòng khách rất rộng rãi.", "Còn đây là khu bếp đẹp.", "Giá chỉ 6 tỷ 8 thôi nha.", "Cảm ơn mọi người."]


@pytest.fixture
def stage(models):  # noqa: F811
    transcript = talk(*LINES)
    transcript.silences = [Silence(start=a.end, end=b.start) for a, b in zip(transcript.phrases, transcript.phrases[1:])]
    scenes = {("nha", "s1"): scene("s1", "living", 0, 9), ("nha", "s2"): scene("s2", "kitchen", 9, 18), ("nha", "s3"): scene("s3", "facade", 20, 22)}
    layout, faces = compose.Layout(models), lambda a, b: HEAD
    built = tl.build(make_plan(transcript, {"nha": list(scenes.values())}, {}), transcript, "dan", META, "9:16", None, False, True, layout, faces)

    def do(timeline=built, selected=None, **command):
        return run(timeline, [Command(**command)], Context(transcript, scenes, selected, layout, faces, built))
    do.built, do.layout = built, layout
    return do


def text_at(timeline, words):
    return next(t for t in timeline.texts if words in " ".join(w.text for w in t.words))


def test_colour_touches_only_its_target(stage):
    before = stage.built.model_dump()
    out = stage(do="style_text", where="price", color="yellow")
    assert stage.built.model_dump() == before
    price = text_at(out.timeline, "6 TỶ 8")
    colours = {s.id: s.color.value for s in out.timeline.styles}
    assert colours[price.style] == "#ffd60a"
    word = next(w for t in out.timeline.texts for w in t.words if w.text.lower() == "giá")
    assert colours[word.style] == "#ffd60a"
    same = [t for t in out.timeline.texts if "phòng khách" in " ".join(w.text for w in t.words)]
    assert same == [t for t in stage.built.texts if t.id == same[0].id]
    assert out.timeline.clips == stage.built.clips and not out.warnings
    # Đổi màu nhiều lần không để lại kiểu chữ thừa.
    again = stage(out.timeline, do="style_text", where="price", color="red")
    assert len(again.timeline.styles) == len(out.timeline.styles)


def test_facts_need_confirmation(stage):
    changed = stage(do="set_text", where="text:6 tỷ 8", text="7 tỷ")
    assert len(changed.warnings) == 2 and text_at(changed.timeline, "7 TỶ")
    assert not stage(do="set_text", where="first", text="Nhà đẹp nè").warnings
    assert stage(do="set_text", where="first", text="Nhà 5 tầng").warnings
    with pytest.raises(CommandError, match="khu vực"):
        stage(do="set_text", where="first", text="Giá tốt tại [khu vực]")


def test_first_text_replaces_whole_opening(stage):
    out = stage(do="set_text", where="first", text="Nhà phố đẹp ở quận mình")
    opening = [t for t in out.timeline.texts if t.start < 1.2]
    assert [" ".join(w.text for w in t.words) for t in opening] == ["Nhà phố đẹp ở quận mình"]


def test_text_never_covers_face_or_leaves_safe_area(stage):
    for command in (dict(position="up"), dict(position="middle"), dict(size=250), dict(layer="front"), dict(position="top"), dict(position="bottom")):
        out = stage(do="style_text", where="all", **command)
        for text in (t for t in out.timeline.texts if t.layer == "front"):
            _, h = stage.layout.extent(out.timeline, text)
            face = tl.face_box(out.timeline, text.start, text.end, lambda a, b: HEAD)
            if face and h < 0.3:
                assert text.y + h / 2 <= face[1] + 1e-3 or text.y - h / 2 >= face[3] - 1e-3


def lips_match(timeline):
    for clip in (c for c in timeline.clips if c.source == "dan"):
        part = next(p for p in timeline.speech if p.start - 1e-3 <= clip.start and clip.end <= p.end + 1e-3)
        assert clip.source_start - part.source_start == pytest.approx(clip.start - part.start, abs=3e-3)


def test_scenes_and_presenter(stage):
    gone = stage(do="show_presenter", where="scene:kitchen")
    assert all(c.scene_id != "s2" for c in gone.timeline.clips)
    lips_match(gone.timeline)
    back = stage(gone.timeline, do="show_scene", scene="kitchen", where="scene:kitchen")
    said = next(p for p in talk(*LINES).phrases if "bếp" in p.text)
    assert any(c.scene_id == "s2" and c.start <= said.start + 0.5 and c.end >= said.end - 0.6 for c in back.timeline.clips)
    lips_match(back.timeline)
    short = stage(do="show_scene", scene="facade", where="time:0-4")
    facade = [c for c in short.timeline.clips if c.scene_id == "s3"]
    assert facade and all(c.source_start >= 20 and c.source_start + c.end - c.start <= 22.01 for c in facade)
    lips_match(short.timeline)
    with pytest.raises(CommandError, match="chưa có cảnh ban công"):
        stage(do="show_scene", scene="balcony", where="last")
    with pytest.raises(CommandError, match="vốn đã là người dẫn"):
        stage(do="show_presenter", where="last")


def test_cutting_time(stage):
    out = stage(do="cut_silence", where="all")
    assert out.timeline.duration < stage.built.duration - 0.8 and not out.warnings
    lips_match(out.timeline)
    for word in (w for p in talk(*LINES).phrases for w in p.words):
        assert any(p.source_start <= word.start and word.end <= p.source_start + p.end - p.start + 0.02 for p in out.timeline.speech)
    assert [w.text for t in out.timeline.texts for w in t.words] == [w.text for t in stage.built.texts for w in t.words]
    with pytest.raises(CommandError):
        stage(out.timeline, do="cut_silence", where="all")
    middle = stage(do="cut_silence", where="middle")
    assert out.timeline.duration < middle.timeline.duration < stage.built.duration
    cut = stage(do="cut_range", where="time:0-1")
    assert cut.timeline.duration == pytest.approx(stage.built.duration - 1, abs=0.05)
    assert "Chào mọi người" in cut.warnings[0]
    lips_match(cut.timeline)


def test_every_command_leaves_a_valid_timeline(stage):
    """Chạy chồng nhiều lệnh bất kỳ; timeline phải luôn hợp lệ và khớp khẩu hình."""
    current = stage.built
    for command in [dict(do="show_scene", scene="living", where="time:2"), dict(do="cut_range", where="time:3-4.3"), dict(do="style_text", where="all", case="upper"),
                    dict(do="show_presenter", where="middle"), dict(do="transition", where="all", kind="flash"), dict(do="add_text", where="last", text="Hẹn gặp"),
                    dict(do="show_scene", scene="kitchen", where="time:1.1-2.7"), dict(do="cut_silence", where="all"), dict(do="delete_text", where="title"),
                    dict(do="cut_range", where="time:0.5-1.9"), dict(do="like_sample", where="all"), dict(do="show_scene", scene="facade", where="last")]:
        current = stage(current, **command).timeline
        lips_match(current)
        assert tl.Timeline.model_validate(current.model_dump()) == current


def test_chat_api(client, settings, models, tmp_path):  # noqa: F811
    settings.resources_dir.symlink_to(models)
    ffmpeg("-f", "lavfi", "-i", "color=c=gray:s=270x480:r=10:d=14", "-f", "lavfi", "-i", "sine=440:d=14", "-pix_fmt", "yuv420p", tmp_path / "a.mp4")
    pid = new_project(client)
    speaker = upload(client, pid, tmp_path / "a.mp4", "presenter").json()["id"]
    house = upload(client, pid, tmp_path / "a.mp4").json()["id"]
    wait_done(client, pid)
    db = Database(settings.db_path)
    fill(client, db, speaker, talk(*LINES))
    fill(client, db, house, SceneList(scenes=[scene("s1", "living", 0, 6), scene("s2", "kitchen", 6, 12)]))
    url = f"/api/projects/{pid}"
    assert client.post(f"{url}/chat", json={"text": "hoàn tác"}).status_code == 409
    client.post(f"{url}/timeline/build", json={"cut_silences": False})
    for _ in range(100):
        if (state := client.get(f"{url}/timeline").json())["timeline"]:
            break
        time.sleep(0.1)
    built = state["timeline"]

    def chat(text, **extra):
        state = client.post(f"{url}/chat", json={"text": text, **extra}).json()
        return state, state["messages"][-1]
    state, answer = chat("đổi chữ giá sang màu vàng rồi bỏ cảnh bếp")
    assert answer["status"] == "done" and state["version"] == 2 and state["timeline"] != built  # nhiều việc vẫn là một bước
    state, answer = chat("hoàn tác")
    assert state["timeline"] == built and "Đã hoàn tác" in answer["text"]
    for refused in ("cho nhạc nhỏ lại", "abc xyz", "bỏ cảnh ban công", "đừng xóa chữ nào", "chữ này màu đỏ", "bỏ cảnh bếp rồi hoàn tác"):
        state, answer = chat(refused)
        assert answer["status"] == "refused" and state["timeline"] == built and state["version"] == 1, refused
    chosen = built["texts"][0]
    state, _ = chat("chữ này màu đỏ", selected={"kind": "text", "id": chosen["id"]})
    changed = [t["id"] for t, old in zip(state["timeline"]["texts"], built["texts"]) if t != old]
    assert changed == [chosen["id"]]

    where = [i for i, t in enumerate(built["texts"]) if "6" in json.dumps([w["text"] for w in t["words"]])][0]
    asked, answer = chat("sửa chữ 6 tỷ 8 thành 7 tỷ")
    assert answer["status"] == "pending" and asked["timeline"] == state["timeline"] and "7 tỷ" in answer["text"]
    done = client.post(f"{url}/chat/{answer['id']}/confirm").json()
    assert "tỷ" in json.dumps(done["timeline"]["texts"][where], ensure_ascii=False) and done["version"] == state["version"] + 1
    assert client.post(f"{url}/chat/{answer['id']}/confirm").status_code == 409
    _, answer = chat("xóa hết phụ đề")
    client.post(f"{url}/timeline/undo")
    assert client.post(f"{url}/chat/{answer['id']}/confirm").status_code == 409  # timeline đã khác lúc hỏi
    assert client.post(f"{url}/timeline/undo").json()["version"] == 1


def test_replacement_keeps_capitals(stage):
    out = stage(do="set_text", where="text:6 tỷ 8", text="7 tỷ")
    assert text_at(out.timeline, "7 TỶ") and "7 TỶ" in out.done[0]
