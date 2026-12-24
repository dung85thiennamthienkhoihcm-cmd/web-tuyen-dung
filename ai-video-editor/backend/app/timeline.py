"""Timeline: nguồn duy nhất cho khung xem thử, bản xem nhanh và bản xuất. Thời gian tính bằng giây trên video thành phẩm."""
import math
import re
from typing import Annotated, Callable, Literal

from pydantic import Field, StringConstraints, model_validator

from .content import Silence, Transcript
from .dna import Animation, Attr, Range, StyleDNA, Strict, TextStyle, Unit
from .matching import SCENE_TOPICS, PlanItem, topic_span

FPS = 30
SIZES = {"9:16": (1080, 1920), "16:9": (1920, 1080), "1:1": (1080, 1080), "4:5": (1080, 1350)}
# Lề để chữ không nằm dưới nút và chú thích của TikTok: trái, trên, phải, dưới.
SAFE = (0.06, 0.09, 0.94, 0.80)
PUNCH = 1.12  # phóng nhẹ người dẫn ở chỗ đổi ý, giữ nhịp cắt như video mẫu
Seconds = Annotated[float, Field(ge=0, le=36000)]
Id = Annotated[str, StringConstraints(pattern=r"^[a-z0-9]{1,40}$")]
TransitionKind = Literal["cut", "blur", "flash", "fade_black"]


class Clip(Strict):
    id: Id
    source: Id  # id của tệp video
    scene_id: str | None = None  # None: người dẫn
    start: Seconds
    end: Seconds
    source_start: Seconds
    transition: TransitionKind = "cut"  # chuyển từ đoạn trước sang đoạn này
    zoom: Annotated[float, Field(ge=1, le=3)] = 1


class TextWord(Strict):
    text: Annotated[str, StringConstraints(min_length=1, max_length=80)]
    start: Seconds
    end: Seconds
    style: str | None = None  # kiểu riêng của từ nhấn mạnh


class Text(Strict):
    id: Id
    start: Seconds
    end: Seconds
    words: Annotated[list[TextWord], Field(min_length=1, max_length=60)]
    style: str
    x: Unit
    y: Unit
    scale: Annotated[float, Field(ge=0.2, le=8)] = 1
    layer: Literal["front", "behind_person"] = "front"


class Speech(Strict):
    """Một khúc tiếng gốc của người dẫn được giữ lại."""
    start: Seconds
    end: Seconds
    source_start: Seconds


class Timeline(Strict):
    width: Annotated[int, Field(ge=16, le=4096)]
    height: Annotated[int, Field(ge=16, le=4096)]
    fps: Literal[30] = FPS
    duration: Annotated[float, Field(gt=0, le=36000)]
    presenter: Id
    transition_duration: Annotated[float, Field(ge=0.05, le=1)] = 0.25
    clips: Annotated[list[Clip], Field(min_length=1)]
    speech: Annotated[list[Speech], Field(min_length=1)]
    texts: list[Text]
    styles: Annotated[list[TextStyle], Field(min_length=1, max_length=30)]

    @model_validator(mode="after")
    def consistent(self):
        at = 0.0
        for clip in self.clips:
            if abs(clip.start - at) > 1e-3 or clip.end - clip.start < 1 / self.fps - 1e-3:
                raise ValueError("Các đoạn hình phải nối liền nhau.")
            at = clip.end
        if abs(at - self.duration) > 1e-3:
            raise ValueError("Hình phải phủ hết thời lượng.")
        known = {s.id for s in self.styles}
        for text in self.texts:
            if not 0 <= text.start < text.end <= self.duration + 1e-3:
                raise ValueError("Chữ phải nằm trong thời lượng video và có độ dài.")
            if not {text.style, *(w.style for w in text.words if w.style)} <= known:
                raise ValueError("Kiểu chữ không tồn tại.")
        if len({c.id for c in self.clips}) < len(self.clips) or len({t.id for t in self.texts}) < len(self.texts):
            raise ValueError("Mã đoạn bị trùng.")
        self.texts.sort(key=lambda t: t.start)
        return self


def snap(t: float) -> float:
    return round(round(t * FPS) / FPS, 4)


# ---------- Tiếng ----------

def keep_speech(duration: float, silences: list[Silence], cut: bool) -> list[Speech]:
    """Các khúc tiếng được giữ. Cắt khoảng lặng vẫn chừa hơi thở hai bên để không mất đuôi từ."""
    spans, at = [], 0.0
    for gap in silences if cut else []:
        a = 0.0 if gap.start == 0 else snap(gap.start + 0.2)
        b = duration if gap.end >= duration else snap(gap.end - 0.15)
        if b - a >= 0.2:
            if a - at >= 0.1:
                spans.append((at, a))
            at = b
    if duration - at >= 0.1:
        spans.append((at, duration))
    speech, now = [], 0.0
    for a, b in spans:
        length = snap(b - a)
        speech.append(Speech(start=now, end=snap(now + length), source_start=a))
        now = snap(now + length)
    return speech


def to_timeline(speech: list[Speech], t: float) -> float:
    """Thời điểm trong video người dẫn → thời điểm trên timeline."""
    for part in speech:
        if t < part.source_start:
            return part.start
        if t <= part.source_start + part.end - part.start:
            return part.start + t - part.source_start
    return speech[-1].end


def presenter_parts(speech: list[Speech], start: float, end: float) -> list[tuple[float, float, float]]:
    """Người dẫn trong khoảng này: (đầu, cuối, vị trí nguồn), luôn khớp khẩu hình với tiếng."""
    return [(max(start, p.start), min(end, p.end), p.source_start + max(start, p.start) - p.start)
            for p in speech if min(end, p.end) - max(start, p.start) > 1e-3]


# ---------- Phong cách ----------

def default_styles() -> list[TextStyle]:
    def style(sid, name, color):
        def a(value):
            return Attr(value=value, confidence=1, source="estimated")
        pop = Animation(kind="scale_up", duration=0.15)
        return TextStyle(
            id=sid, name=name, font=a("montserrat"), weight=a(800), size=a(0.036), tracking=a(-0.02), line_height=a(1.15),
            letter_case=a("mixed"), color=a(color), gradient=a(None), stroke=a(None), shadow=a(0.6), x=a(0.5), y=a(0.62), align=a("center"),
            rotation=a(0), layer=a("front"), reveal=a("word"), animation_in=a(pop), animation_out=a(Animation(kind="none", duration=0)),
            duration=a(Range(low=0.5, high=2)), words=a(Range(low=2, high=4)), screen_time=0, samples=[])
    return [style("mac-dinh", "Chữ chính mặc định", "#ffffff"), style("mac-dinh-nhan", "Chữ nhấn mặc định", "#ffd84a")]


def pick_styles(styles: list[TextStyle]) -> tuple[TextStyle, TextStyle]:
    """Kiểu chữ chính: có trên hình lâu nhất trong các kiểu dễ đọc. Kiểu nhấn: khác màu hoặc khác font rõ nhất."""
    def colour(s):
        value = (s.gradient.value.end if s.gradient.value else s.color.value).lstrip("#")
        return [int(value[i:i + 2], 16) for i in (0, 2, 4)]
    readable = [s for s in styles if 0.018 <= s.size.value <= 0.07 and s.layer.value == "front"] or styles
    main = max(readable, key=lambda s: s.screen_time)

    def contrast(s):
        rgb = colour(s)
        differs = sum(abs(a - b) for a, b in zip(rgb, colour(main))) / 765
        vivid = (max(rgb) - min(rgb)) / 255
        return s.font.confidence + differs + vivid + 0.4 * (s.font.value != main.font.value) + min(s.screen_time, 5) / 10
    others = [s for s in readable if s is not main and s.size.value >= 0.75 * main.size.value]
    return main, max(others, key=contrast, default=main)


def readable_copy(style: TextStyle) -> TextStyle:
    """Bản dùng để dựng. Chỉ chỉnh chỗ máy đo, không đụng tới thứ người dùng đã sửa."""
    style = style.model_copy(deep=True)
    # Từng từ rời viết thường là bình thường giữa câu, không phải chủ ý bỏ chữ hoa của tên riêng.
    if style.letter_case.value == "lower" and style.letter_case.source != "user":
        style.letter_case.value = "mixed"
    # Bóng mờ trên nền tối đo không ra; chữ sáng cần một chút bóng để đọc được trên tường trắng.
    light = sum(int(style.color.value[i:i + 2], 16) for i in (1, 3, 5)) > 450
    if light and style.shadow.source != "user":
        style.shadow.value = max(0.35, style.shadow.value)
    return style


# ---------- Từ nhấn mạnh ----------

_UPPER = "A-ZĐÀ-ỸÁÂĂÊÔƠƯ"
_EMPHASIS = [
    re.compile(r"(?i:\d[\d.,]*\s?(?:tỷ|tỉ|triệu)(?:\s\d+)?|(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)\s(?:tỷ|tỉ)(?:\s\w+)?)"),
    re.compile(rf"(?i:quận|phường|huyện|thành phố|đường)\s(?:\d+|[{_UPPER}]\w*(?:\s[{_UPPER}]\w*)?)"),
    re.compile(r"(?i:\d[\d.,]*\s?(?:m2|m²|mét|m\b|tầng|lầu|phòng ngủ|phòng|wc))"),
]


def emphasis(text: str, topic: str) -> tuple[int, int] | None:
    """Cụm đáng nhấn nhất của câu: giá, địa danh, tên khu vực nhà, rồi tới số đo."""
    for index, pattern in enumerate(_EMPHASIS):
        if index == 2 and (span := topic_span(text, topic)):
            return span
        if m := pattern.search(text):
            return m.span()
    return topic_span(text, topic)


# ---------- Dựng timeline từ kịch bản ----------

def build(plan: list[PlanItem], transcript: Transcript, presenter: str, meta: dict, ratio: str, dna: StyleDNA | None,
          cut_silences: bool, big_titles: bool, layout, faces: Callable[[float, float], tuple | None]) -> Timeline:
    """layout: đo khổ chữ (compose.Layout). faces(a, b): khung mặt trên hình thành phẩm trong khoảng thời gian nguồn."""
    width, height = SIZES[ratio]
    end = snap(min(meta["duration"], plan[-1].end + 0.4))
    silences = [s for s in transcript.silences if s.start < end]
    speech = keep_speech(end, [Silence(start=s.start, end=min(s.end, end)) for s in silences], cut_silences)
    duration = speech[-1].end
    styles = [readable_copy(s) for s in dna.text_styles] if dna and dna.text_styles else default_styles()
    main, accent = pick_styles(styles)
    average = dna.average_shot.value if dna else 2.5

    clips = _clips(plan, speech, duration, presenter, average)
    seconds = _transitions(clips, dna)
    timeline = Timeline(width=width, height=height, duration=duration, presenter=presenter, transition_duration=seconds,
                        clips=clips, speech=speech, texts=[], styles=styles)

    by_id = {p.id: p for p in transcript.phrases}
    texts: list[Text] = []
    limit = int(max(2, min(5, round(main.words.value.high))))
    for item in plan:
        words = by_id[item.phrase_id].words
        marked, at = set(), 0
        if span := emphasis(item.text, item.topic):
            for i, w in enumerate(words):
                if at < span[1] and at + len(w.text) > span[0]:
                    marked.add(i)
                at += len(w.text) + 1
        timed = [TextWord(text=w.text.strip(".,;:!?…\"“”") or w.text, start=(a := snap(to_timeline(speech, w.start))),
                          end=max(snap(to_timeline(speech, w.end)), snap(a + 1 / FPS)), style=accent.id if i in marked else None)
                 for i, w in enumerate(words)]
        timed = [w for w in timed if w.start < duration - 0.05]
        if not timed:
            continue
        title = None
        if big_titles and marked and len(marked) <= 4 and max(marked) < len(timed):
            title = _title(timeline, [timed[i].model_copy(update={"style": None}) for i in sorted(marked)],
                           snap(min(duration, to_timeline(speech, item.end))), main, layout, faces)
        groups, current = [], []
        for i, word in enumerate(timed):
            if title and i in marked:  # đã hiện bằng chữ lớn
                if current:
                    groups.append(current)
                current = []
                continue
            run = len(marked) if i in marked and i - 1 not in marked else 0
            if current and run and len(current) + run > limit:  # giữ cụm nhấn mạnh nguyên vẹn
                groups.append(current)
                current = []
            current.append(word)
            pause = i + 1 < len(timed) and timed[i + 1].start - word.end > 0.35
            if len(current) >= limit and not (i in marked and i + 1 in marked) or pause or words[i].text[-1] in ".,;:!?…":
                groups.append(current)
                current = []
        if current:
            groups.append(current)
        # Một từ lẻ ở cuối thì gộp vào cụm trước, trừ khi giữa chúng có chữ lớn.
        for i in range(len(groups) - 1, 0, -1):
            if len(groups[i]) == 1 and len(groups[i - 1]) <= limit and groups[i][0].start - groups[i - 1][-1].end < 0.1:
                groups[i - 1:i + 1] = [groups[i - 1] + groups[i]]
        if title:
            texts.append(title)
        for group in groups:
            texts.append(Text(id="x", start=group[0].start, end=max(group[-1].end, group[0].start + 0.1), words=group,
                              style=main.id, x=main.x.value, y=main.y.value))
    _hold(texts, duration)
    for i, text in enumerate(texts):
        text.id = f"t{i + 1}"
        if text.layer == "front":
            place(timeline, text, layout, faces)
    return Timeline.model_validate(timeline.model_copy(update={"texts": texts}).model_dump())


def _clips(plan, speech, duration, presenter, average) -> list[Clip]:
    clips: list[Clip] = []
    zoomed = False

    def add(source, scene_id, start, end, source_start, zoom=1.0):
        if end - start >= 1 / FPS - 1e-6:
            clips.append(Clip(id=f"c{len(clips) + 1}", source=source, scene_id=scene_id, start=start, end=end,
                              source_start=round(source_start, 3), zoom=zoom))
    joints = [p.start for p in speech[1:]]

    def boundary(t):
        """Điểm cắt hình rơi ngay sau chỗ bỏ khoảng lặng thì cắt trùng luôn chỗ đó, tránh mẩu hình lẻ."""
        at = snap(to_timeline(speech, t))
        return next((j for j in joints if 0 <= at - j <= 0.3), at)
    shots = [s for item in plan for s in item.shots]
    for i, shot in enumerate(shots):
        start = clips[-1].end if clips else 0.0
        end = duration if i == len(shots) - 1 else boundary(shot.end)
        if shot.scene_id:
            add(shot.source, shot.scene_id, start, end, shot.source_start)
            zoomed = False
            continue
        for a, b, source_start in presenter_parts(speech, start, end):
            last = clips[-1] if clips else None
            joined = last and last.source == presenter and abs(last.source_start + last.end - last.start - source_start) < 0.02
            if joined and last.end - last.start < average:
                last.end = b  # câu liền mạch và đoạn trước còn ngắn: giữ nguyên khung hình
                continue
            if last and last.source == presenter and last.end - last.start >= 0.7:
                zoomed = not zoomed
            add(presenter, None, a, b, source_start, PUNCH if zoomed else 1.0)
    return clips


def _transitions(clips: list[Clip], dna: StyleDNA | None) -> float:
    """Chia kiểu chuyển cảnh theo đúng tỷ lệ của video mẫu. Trả về thời lượng chuyển."""
    kinds = {t.kind: t for t in dna.transitions.value if t.share > 0} if dna else {}
    owed = dict.fromkeys(kinds, 0.0)
    for before, clip in zip(clips, clips[1:]):
        if not kinds or before.source == clip.source and before.scene_id == clip.scene_id:
            continue
        for kind, t in kinds.items():
            owed[kind] += t.share
        clip.transition = max(owed, key=owed.get)
        owed[clip.transition] -= 1
    lengths = [t.duration for k, t in kinds.items() if k != "cut" and t.duration > 0]
    return round(min(0.5, max(0.15, sum(lengths) / len(lengths))), 3) if lengths else 0.25


def _title(timeline, words, end, main, layout, faces) -> Text | None:
    """Chữ lớn sau lưng người dẫn, ngang đỉnh đầu; chỉ dùng khi thấy rõ mặt và còn chỗ."""
    start = words[0].start
    end = min(end, snap(words[-1].end + 1.2))
    clip = next((c for c in timeline.clips if c.start <= start + 1e-3 < c.end), None)
    if clip is None or clip.source != timeline.presenter:
        return None
    end = min(end, clip.end)
    face = face_box(timeline, start, end, faces)
    if end - start < 0.6 or face is None or face[3] - face[1] > 0.3:
        return None
    text = Text(id="x", start=start, end=end, words=words, style=main.id, x=0.5, y=0.5, layer="behind_person")
    for word in text.words:
        word.text = word.text.upper()
    w, h = layout.extent(timeline, text)
    scale = min(0.86 / w, 0.16 / h, 6.0)
    text.scale = math.floor(max(1.0, scale) * 100) / 100
    h *= text.scale
    text.y = round(max(SAFE[1] + h / 2, face[1] - h * 0.3), 3)
    return text


def _hold(texts: list[Text], duration: float) -> None:
    """Chữ ở lại tới khi chữ sau hiện ra nếu khoảng hở ngắn, để không nhấp nháy."""
    texts.sort(key=lambda t: t.start)
    # Chữ sau lưng người đã được đặt vừa trong đoạn có người, không kéo dài sang cảnh khác.
    for layer, linger in (("front", 0.4), ("behind_person", 0)):
        row = [t for t in texts if t.layer == layer]
        for text, following in zip(row, [*row[1:], None]):
            limit = following.start if following else duration
            text.end = snap(max(text.start + 1 / FPS, min(limit, text.end + linger)))


def face_box(timeline: Timeline, start: float, end: float, faces) -> tuple | None:
    """Khung mặt người dẫn (trái, trên, phải, dưới; 0..1) trên hình thành phẩm, đã tính phóng to."""
    boxes = []
    for clip in timeline.clips:
        a, b = max(start, clip.start), min(end, clip.end)
        if clip.source != timeline.presenter or b <= a:
            continue
        if box := faces(clip.source_start + a - clip.start, clip.source_start + b - clip.start):
            boxes.append([0.5 + (v - 0.5) * clip.zoom for v in box])
    if not boxes:
        return None
    return tuple(f(v) for f, v in zip((min, min, max, max), zip(*boxes)))


def place(timeline: Timeline, text: Text, layout, faces) -> None:
    """Đưa chữ vào vùng an toàn và tránh mặt người dẫn."""
    w, h = layout.extent(timeline, text)
    left, top, right, bottom = SAFE

    def inside(value, low, high):
        return (low + high) / 2 if low > high else min(high, max(low, value))
    text.x = round(inside(text.x, left + w / 2, right - w / 2), 3)
    y = inside(text.y, top + h / 2, bottom - h / 2)
    face = face_box(timeline, text.start, text.end, faces)
    if face and text.x - w / 2 < face[2] and text.x + w / 2 > face[0] and y - h / 2 < face[3] + 0.015 and y + h / 2 > face[1] - 0.015:
        below, above = face[3] + 0.02 + h / 2, face[1] - 0.02 - h / 2
        if below + h / 2 <= bottom:
            y = below
        elif above - h / 2 >= top:
            y = above
    text.y = round(y, 3)


def without_missing(timeline: Timeline, existing: set[str]) -> Timeline:
    """Clip căn nhà đã bị xóa khỏi dự án thì đoạn đó quay về người dẫn."""
    if all(c.source in existing for c in timeline.clips):
        return timeline
    clips = []
    for clip in timeline.clips:
        clips += [clip] if clip.source in existing else presenter_clips(timeline, clip)
    return timeline.model_copy(update={"clips": clips})


def presenter_clips(timeline: Timeline, clip: Clip) -> list[Clip]:
    parts = presenter_parts(timeline.speech, clip.start, clip.end)
    return [Clip(id=clip.id if i == 0 else f"{clip.id}z{i}", source=timeline.presenter, start=a, end=b, source_start=round(s, 3),
                 transition=clip.transition if i == 0 else "cut") for i, (a, b, s) in enumerate(parts)]
