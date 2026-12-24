"""Ghép từng câu trong lời dẫn với cảnh căn nhà.

Quy tắc rõ ràng, chạy lại cho cùng kết quả: câu nói về khu vực nào thì chỉ lấy cảnh mang nhãn đó.
Không có cảnh phù hợp thì giữ người dẫn, không chèn cảnh sai.
"""
import re
import unicodedata

from pydantic import BaseModel

from .content import SCENE_LABELS, Phrase, Scene, Transcript

# Chủ đề → nhãn cảnh chấp nhận được, ưu tiên từ trái sang.
SCENE_TOPICS = {
    "living": ["living"], "kitchen": ["kitchen"], "bedroom": ["bedroom"], "bathroom": ["bathroom"], "stairs": ["stairs"],
    "balcony": ["balcony"], "rooftop": ["rooftop"], "yard": ["yard"], "facade": ["facade", "street"],
    "street": ["street", "facade"], "area": ["area", "street"],
}
TOPIC_NAMES = SCENE_LABELS | {
    "hook": "Mở đầu", "price": "Giá bán", "legal": "Pháp lý", "contact": "Kêu gọi liên hệ", "closing": "Kết thúc", "talk": "Trò chuyện"}

_PATTERNS = [(topic, re.compile(rf"\b(?:{words})\b")) for topic, words in [
    # Giá, pháp lý, liên hệ xét trước: đây là lúc người xem cần thấy người dẫn.
    ("contact", r"liên hệ|gọi (?:ngay|cho|điện)|nhắn tin|inbox|bình luận|để lại (?:số|bình luận)|theo dõi|follow|hotline|zalo"),
    ("price", r"(?<!đánh )giá(?! trị| đình| như)|\d+ ?(?:tỷ|tỉ|triệu)|(?:tỷ|tỉ) \w+|thương lượng|trả góp|vay ngân hàng"),
    ("legal", r"pháp lý|sổ (?:hồng|đỏ|riêng)|công chứng|hoàn công|sang tên"),
    ("living", r"phòng khách|sofa|gian khách"),
    ("kitchen", r"bếp|phòng ăn|bàn ăn|bàn đảo"),
    ("bedroom", r"phòng ngủ|phòng master|giường"),
    ("bathroom", r"phòng tắm|nhà tắm|nhà vệ sinh|phòng vệ sinh|toilet|wc|bồn tắm"),
    ("stairs", r"cầu thang|thang máy|giếng trời"),
    ("balcony", r"ban công|lô gia|logia"),
    ("rooftop", r"sân thượng|tầng thượng|sân phơi"),
    ("yard", r"sân vườn|sân sau|sân trước|khu vườn|hồ bơi|tiểu cảnh"),
    ("facade", r"mặt tiền|mặt phố|bên ngoài nhà|bề ngang|ngang \d+"),
    ("street", r"hẻm|ngõ|con đường|đường trước nhà|đường nhựa|xe hơi|ô tô|oto|lộ giới"),
    ("area", r"tiện ích|(?:gần|sát|kế|cạnh|cách) (?:\w+ ){0,3}(?:chợ|trường|bệnh viện|siêu thị|công viên|trung tâm|sân bay|metro)|"
             r"khu dân cư|an ninh|vị trí|khu vực"),
]]
MIN_SHOT = 1.0


class Shot(BaseModel):
    """Một đoạn hình. Tiếng luôn là giọng gốc của người dẫn."""
    source: str  # "presenter" hoặc id của clip căn nhà
    scene_id: str | None = None
    start: float  # vị trí trên lời dẫn
    end: float
    source_start: float  # vị trí trong video nguồn


class PlanItem(BaseModel):
    phrase_id: str
    start: float
    end: float
    text: str
    unsure: bool  # có từ nghe chưa chắc
    topic: str
    topic_name: str
    choice: str | None  # người dùng chọn: "presenter" hoặc "<clip>:<cảnh>"
    reason: str
    shots: list[Shot]


def topic_of(text: str) -> str | None:
    """Chủ đề được nhắc sớm nhất; giá, pháp lý và liên hệ luôn thắng."""
    text = unicodedata.normalize("NFC", text).lower()
    found = [(topic, m.start()) for topic, pattern in _PATTERNS if (m := pattern.search(text))]
    for topic, _ in found:
        if topic not in SCENE_TOPICS:
            return topic
    return min(found, key=lambda f: f[1])[0] if found else None


def topic_span(text: str, topic: str) -> tuple[int, int] | None:
    """Vị trí cụm từ đã khiến câu mang chủ đề này."""
    pattern = dict(_PATTERNS).get(topic)
    match = pattern.search(text.lower()) if pattern else None
    return match.span() if match else None


def make_plan(transcript: Transcript, clips: dict[str, list[Scene]], choices: dict[str, str]) -> list[PlanItem]:
    """clips: id clip → các cảnh. choices: id câu → lựa chọn của người dùng."""
    phrases = transcript.phrases
    used: dict[tuple[str, str], float] = {}  # đã dùng tới đâu trong mỗi cảnh, để không lặp hình
    scenes = {(clip, s.id): s for clip, found in clips.items() for s in found}
    # Cảnh người dùng chỉ định được giữ chỗ trước.
    reserved = {tuple(v.split(":", 1)) for v in choices.values() if ":" in v}
    items, previous = [], None
    for index, phrase in enumerate(phrases):
        # Hình phủ tới lúc câu sau bắt đầu, để không hở khung ở chỗ nghỉ.
        start = phrase.start if index else 0.0
        end = phrases[index + 1].start if index + 1 < len(phrases) else phrase.end
        topic, carried = topic_of(phrase.text), False
        if topic is None and previous in SCENE_TOPICS and phrases[index - 1].text[-1] not in ".?!…":
            topic, carried = previous, True
        if topic is None or topic in SCENE_TOPICS:
            if index == 0:
                topic = "hook"
            elif index == len(phrases) - 1:
                topic = "closing"
        topic = topic or "talk"
        previous = topic

        choice, shots = choices.get(phrase.id), None
        if choice == "presenter":
            reason = "Bạn chọn người dẫn."
        elif choice and tuple(choice.split(":", 1)) in scenes:
            key = tuple(choice.split(":", 1))
            shots, reason = cover(start, end, [key], scenes, {}), "Bạn chọn cảnh này."
            used[key] = scenes[key].end
        else:
            choice = None
            if topic in SCENE_TOPICS:
                keys = rank(topic, scenes, used, reserved)
                shots = cover(start, end, keys, scenes, used) if keys else None
                name = SCENE_LABELS[topic]
                if shots is None:
                    reason = f"Nhắc tới {name.lower()} nhưng chưa có cảnh phù hợp, nên giữ người dẫn."
                elif carried:
                    reason = f"Nói tiếp ý về {name.lower()}."
                else:
                    reason = f"Nhắc tới {name.lower()}."
                if shots and any(s.scene_id and not scenes[s.source, s.scene_id].sure for s in shots):
                    reason += " Cảnh này máy đoán chưa chắc, nên kiểm tra."
            else:
                reason = {"hook": "Mở đầu để người xem thấy người dẫn.", "price": "Nói về giá: giữ người dẫn.",
                          "legal": "Nói về pháp lý: giữ người dẫn.", "contact": "Lời kêu gọi: giữ người dẫn.",
                          "closing": "Kết thúc bằng người dẫn."}.get(topic, "Không nhắc tới khu vực nào của căn nhà.")
        items.append(PlanItem(
            phrase_id=phrase.id, start=start, end=end, text=phrase.text, topic=topic, topic_name=TOPIC_NAMES[topic],
            unsure=not phrase.edited and any(w.probability < 0.5 for w in phrase.words), choice=choice, reason=reason,
            shots=shots or [presenter(start, end)]))
    return items


def presenter(start: float, end: float) -> Shot:
    return Shot(source="presenter", start=start, end=end, source_start=start)


def rank(topic: str, scenes: dict, used: dict, reserved: set) -> list[tuple[str, str]]:
    labels = SCENE_TOPICS[topic]

    def left(key):
        return scenes[key].end - used.get(key, scenes[key].start)
    keys = [k for k, s in scenes.items() if s.label in labels and left(k) >= MIN_SHOT]
    # Cảnh đoán chưa chắc chỉ dùng khi không có cảnh chắc chắn nào, để khỏi chèn nhầm phòng.
    keys = [k for k in keys if scenes[k].sure] or keys
    return sorted(keys, key=lambda k: (labels.index(scenes[k].label), k in reserved, k in used, -scenes[k].quality))


def cover(start: float, end: float, keys: list, scenes: dict, used: dict) -> list[Shot] | None:
    """Phủ khoảng thời gian bằng lần lượt các cảnh; thiếu hình thì phần cuối trả về người dẫn."""
    shots, at = [], start
    for key in keys:
        begin = used.get(key, scenes[key].start)
        length = min(end - at, scenes[key].end - begin)
        rest = end - at - length
        if 0 < rest < MIN_SHOT and length - (MIN_SHOT - rest) >= MIN_SHOT:
            length -= MIN_SHOT - rest  # chừa đủ một giây cho đoạn sau, tránh nháy hình
        shots.append(Shot(source=key[0], scene_id=key[1], start=round(at, 3), end=round(at + length, 3), source_start=round(begin, 3)))
        used[key] = begin + length
        at += length
        if end - at < 0.05:
            break
    if end - at >= 0.05:
        shots.append(presenter(round(at, 3), end))
    return shots
