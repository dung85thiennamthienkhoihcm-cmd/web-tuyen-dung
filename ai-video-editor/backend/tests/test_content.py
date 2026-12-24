"""Lời dẫn, cảnh và ghép cảnh. Hai bài cuối dùng mô hình thật khi có sẵn tư liệu (AVE_TEST_FOOTAGE)."""
import os
import re
import time
import unicodedata
from pathlib import Path

import numpy as np
import pytest

from app import media, scenes, speech
from app.content import UNSURE, Phrase, Scene, SceneList, Transcript, Word
from app.matching import make_plan, topic_of
from conftest import ffmpeg, new_project, upload, wait_done

FOOTAGE = Path(os.environ.get("AVE_TEST_FOOTAGE", "/khong-co"))
RESOURCES = Path(os.environ.get("AVE_TEST_RESOURCES", "/khong-co"))


def words(text, start=0.0, step=0.3, probability=0.9):
    return [Word(text=t, start=round(start + i * step, 3), end=round(start + (i + 1) * step - 0.05, 3), probability=probability)
            for i, t in enumerate(text.split())]


def talk(*lines):
    phrases, at = [], 0.0
    for i, line in enumerate(lines):
        w = words(line, at)
        phrases.append(Phrase(id=f"p{i + 1}", words=w))
        at = w[-1].end + 0.6
    return Transcript(phrases=phrases, silences=[])


def scene(sid, label, start=0.0, end=20.0, quality=0.8):
    return Scene(id=sid, start=start, end=end, label=label, guess=label, confidence=0.9, quality=quality)


@pytest.mark.parametrize("text, topic", [
    ("Bước vào là phòng khách rộng rãi", "living"),
    ("Bếp đầy đủ nội thất", "kitchen"),
    ("Có 3 phòng ngủ và 2 WC", "bedroom"),
    ("Trước nhà là hẻm xe hơi", "street"),
    ("Mặt tiền rộng 5 mét, hẻm xe hơi", "facade"),
    ("Cách chợ Bà Chiểu 200 mét", "area"),
    ("Giá bán chỉ 6 tỷ 8", "price"),
    ("Nhà có phòng khách, giá 5 tỷ", "price"),
    ("Sổ hồng riêng, công chứng ngay", "legal"),
    ("Liên hệ mình để xem phòng khách nhé", "contact"),
    ("Mình đánh giá rất cao căn này", None),
    ("Căn này có giá trị lâu dài", None),
    ("Chào mọi người", None),
])
def test_topics(text, topic):
    assert topic_of(text) == topic
    assert topic_of(unicodedata.normalize("NFD", text)) == topic


def test_plan_only_uses_matching_scenes():
    speech_ = talk("Chào mọi người đến với căn nhà có phòng khách đẹp.", "Đây là phòng khách rộng,", "rất thoáng mát luôn nha.",
                   "Còn đây là ban công nhé.", "Giá chỉ 6 tỷ thôi nha.", "Cảm ơn mọi người đã xem.")
    clips = {"a": [scene("s1", "kitchen"), scene("s2", "living", quality=0.5)], "b": [scene("s1", "living", quality=0.9)]}
    plan = make_plan(speech_, clips, {})
    assert [i.topic for i in plan] == ["hook", "living", "living", "balcony", "price", "closing"]
    assert [i.shots[0].source for i in plan] == ["presenter", "b", "a", "presenter", "presenter", "presenter"]
    assert "chưa có cảnh" in plan[3].reason  # thiếu cảnh ban công thì không chèn bừa
    # Hình liền mạch từ đầu tới cuối lời dẫn.
    shots = [s for i in plan for s in i.shots]
    assert shots[0].start == 0 and all(a.end == pytest.approx(b.start) for a, b in zip(shots, shots[1:]))


def test_short_scenes_chain_then_return_to_presenter_without_repeats():
    speech_ = talk("Chào mọi người.", "Phòng khách " + "đẹp " * 18, "Tạm biệt.")
    clips = {"a": [scene("s1", "living", 0, 2), scene("s2", "living", 5, 7.2)]}
    shots = make_plan(speech_, clips, {})[1].shots
    assert [s.source for s in shots] == ["a", "a", "presenter"]
    assert all(s.end - s.start >= 0.99 for s in shots)
    assert shots[2].source_start == shots[2].start  # người dẫn luôn khớp khẩu hình
    for s in shots[:2]:
        limits = {"s1": (0, 2), "s2": (5, 7.2)}[s.scene_id]
        assert limits[0] <= s.source_start and s.source_start + s.end - s.start <= limits[1] + 1e-6


def test_unsure_scene_is_a_last_resort():
    speech_ = talk("Chào mọi người.", "Đây là khu bếp rất đẹp và rộng rãi, đủ chỗ cho cả nhà.", "Tạm biệt.")
    doubtful = scene("s2", "kitchen").model_copy(update={"confidence": 0.47})
    mixed = make_plan(speech_, {"a": [scene("s1", "kitchen", 0, 1.5), doubtful]}, {})[1]
    assert [s.scene_id for s in mixed.shots] == ["s1", None]
    alone = make_plan(speech_, {"a": [doubtful]}, {})[1]
    assert alone.shots[0].scene_id == "s2" and "chưa chắc" in alone.reason
    confirmed = make_plan(speech_, {"a": [doubtful.model_copy(update={"edited": True})]}, {})[1]
    assert "chưa chắc" not in confirmed.reason


def test_user_choice_wins_and_stale_choice_is_ignored():
    speech_ = talk("Chào mọi người.", "Đây là phòng khách.", "Giá 6 tỷ.", "Tạm biệt.")
    clips = {"a": [scene("s1", "living"), scene("s2", "kitchen")]}
    plan = make_plan(speech_, clips, {"p2": "presenter", "p3": "a:s2", "p1": "da-xoa:s9"})
    assert [i.shots[0].source for i in plan] == ["presenter", "presenter", "a", "presenter"]
    assert plan[2].shots[0].scene_id == "s2" and plan[0].choice is None


def test_phrases_silences_and_rewrite():
    w = words("Chào mọi người. Đây là", 1.0) + words("phòng khách", 5.0)
    phrases = speech.split_phrases(w)
    assert [p.text for p in phrases] == ["Chào mọi người.", "Đây là", "phòng khách"]
    gaps = speech.find_silences(w, 8)
    assert [(g.start, g.end) for g in gaps] == [(0, 1), (pytest.approx(2.45), 5), (pytest.approx(5.55), 8)]
    same = speech.rewrite(phrases[2], "Phòng Khách")
    assert [x.start for x in same.words] == [x.start for x in phrases[2].words]
    longer = speech.rewrite(phrases[2], "phòng khách rất rộng")
    assert (longer.start, longer.end, len(longer.words)) == (phrases[2].start, phrases[2].end, 4)


def test_scene_spans_split_on_change_and_absorb_flicker():
    k = np.eye(11)
    chances = np.array([k[0]] * 6 + [k[1]] + [k[0]] * 5 + [k[2]] * 6)
    spans = scenes.split_spans(chances, np.zeros(18), 2)
    assert [s[1] for s in spans] == [12, 18]


def fill(client, db, aid, content):
    with db.connect() as c:
        c.execute("UPDATE assets SET content_status = 'ready', content = ? WHERE id = ?", (content.model_dump_json(), aid))


def test_content_api(client, settings, tmp_path):
    from app.db import Database

    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=320x180:r=25:d=2", "-f", "lavfi", "-i", "sine=440:d=2", "-pix_fmt", "yuv420p", tmp_path / "a.mp4")
    pid = new_project(client)
    speaker = upload(client, pid, tmp_path / "a.mp4", "presenter").json()["id"]
    house = upload(client, pid, tmp_path / "a.mp4").json()["id"]
    wait_done(client, pid)
    assert client.get(f"/api/projects/{pid}/plan").json()["items"] == []
    db = Database(settings.db_path)
    fill(client, db, speaker, talk("Chào mọi người.", "Đây là phòng kháck đẹp.", "Tạm biệt."))
    fill(client, db, house, SceneList(scenes=[scene("s1", "other", 0, 2)]))

    def second():
        return client.get(f"/api/projects/{pid}/plan").json()["items"][1]
    assert second()["topic"] == "talk"
    client.patch(f"/api/assets/{speaker}/phrases/p2", json={"text": "Đây là phòng khách đẹp."})
    assert second()["topic"] == "living" and second()["shots"][0]["source"] == "presenter"
    assert client.patch(f"/api/assets/{house}/scenes/s1", json={"label": "living"}).json()["content"]["scenes"][0]["edited"]
    assert second()["shots"][0]["source"] == house  # sửa chữ và nhãn xong, kế hoạch tự đúng theo
    url = f"/api/projects/{pid}/plan/p2"
    assert client.put(url, json={"choice": "presenter"}).json()["items"][1]["choice"] == "presenter"
    assert client.put(url, json={"choice": f"{house}:s7"}).status_code == 422
    assert client.put(url, json={"choice": None}).json()["items"][1]["shots"][0]["source"] == house
    assert client.patch(f"/api/assets/{house}/scenes/s1", json={"label": "xyz"}).status_code == 422
    client.delete(f"/api/assets/{house}")
    assert second()["shots"][0]["source"] == "presenter"


needs_footage = pytest.mark.skipif(not (FOOTAGE / "loi.wav").exists() or not (RESOURCES / "whisper-accurate").exists(),
                                   reason="Đặt AVE_TEST_FOOTAGE và AVE_TEST_RESOURCES để chạy với mô hình thật")


@needs_footage
def test_real_speech():
    path = FOOTAGE / "loi.mp4"
    result = speech.transcribe(path, media.probe(path), RESOURCES / "whisper-accurate", lambda *_: None)
    heard = re.sub(r"[^\w ]", "", " ".join(p.text for p in result.phrases).lower())
    for expected in ("quận bình thạnh", "phòng khách rộng rãi", "phòng ngủ", "hẻm xe hơi", "sổ hồng riêng"):
        assert expected in heard
    topics = [topic_of(p.text) for p in result.phrases]
    assert [t for t in topics if t] == sorted([t for t in topics if t], key=["facade", "street", "living", "kitchen", "bedroom", "bathroom", "price", "legal", "contact"].index)
    assert {"facade", "living", "kitchen", "bedroom", "bathroom", "price", "contact"} <= set(topics)


@needs_footage
def test_real_scenes(tmp_path):
    path = FOOTAGE / "nha.mp4"
    found = scenes.find_scenes(path, media.probe(path), RESOURCES, tmp_path, "x", lambda *_: None).scenes
    # Clip ghép từ năm cảnh: mặt tiền, phòng trống, bếp, phòng tắm, hồ bơi.
    truth = [("facade", 0, 1.2), ("living", 1.2, 3.0), ("kitchen", 3.0, 4.8), ("bathroom", 4.8, 6.6), ("yard", 6.6, 8.6)]
    assert len(found) == len(truth) == len(list(tmp_path.glob("x-s*.jpg")))
    for got, (label, start, end) in zip(found, truth):
        assert abs(got.start - start) <= 0.5 and abs(got.end - end) <= 0.5
        # Mô hình có thể đoán sai, nhưng khi đó phải báo là chưa chắc.
        assert got.label == label or got.confidence < UNSURE
    assert {"facade", "kitchen", "yard"} <= {s.label for s in found}
