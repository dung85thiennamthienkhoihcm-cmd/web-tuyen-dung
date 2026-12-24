"""Lệnh sửa video ở mức ý định ("đổi chữ giá sang vàng") → timeline mới.

Bộ hiểu câu (assistant.py) chỉ được tạo ra các lệnh có trong danh sách ở đây. Việc tìm đúng chữ, đúng đoạn và
sửa thế nào do mã này quyết định, nên câu hiểu sai cũng không thể làm hỏng timeline hay bịa nội dung.
"""
import re
import unicodedata
from dataclasses import dataclass, field
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from .content import SCENE_LABELS, Phrase, Scene, SceneLabel, Transcript
from .dna import TextStyle
from .edits import spread
from .matching import topic_of
from .timeline import (FPS, SAFE, Clip, Speech, Text, Timeline, keep_speech, place, presenter_parts, snap, to_timeline)

COLORS = {"white": "#ffffff", "black": "#111111", "red": "#ff3b30", "orange": "#ff9500", "yellow": "#ffd60a",
          "green": "#34c759", "blue": "#2f80ff", "purple": "#af52de", "pink": "#ff5fa2"}
COLOR_NAMES = {"white": "trắng", "black": "đen", "red": "đỏ", "orange": "cam", "yellow": "vàng", "green": "xanh lá",
               "blue": "xanh dương", "purple": "tím", "pink": "hồng"}
TRANSITION_NAMES = {"cut": "cắt thẳng", "blur": "lia nhòe", "flash": "chớp sáng", "fade_black": "tối dần"}
WHERE = re.compile(r"all|first|middle|last|title|caption|price|legal|contact|selected|scene:(?:" + "|".join(SCENE_LABELS)
                   + r")|time:\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?|text:.+")


class CommandError(Exception):
    """Lệnh hợp lệ nhưng không làm được trên timeline này; có thông báo cho người dùng."""


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")
    do: Literal["set_text", "style_text", "delete_text", "add_text", "show_scene", "show_presenter", "transition", "cut_silence",
                "cut_range", "like_sample", "undo", "redo", "export", "preview", "unsupported"]
    where: str = "all"
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] | None = None
    color: Literal["white", "black", "red", "orange", "yellow", "green", "blue", "purple", "pink"] | None = None
    size: Literal["bigger", "smaller"] | Annotated[float, Field(ge=20, le=400)] | None = None  # số: phần trăm so với hiện tại
    position: Literal["top", "middle", "bottom", "up", "down"] | None = None
    layer: Literal["front", "behind"] | None = None
    case: Literal["upper", "normal"] | None = None
    scene: SceneLabel | None = None
    kind: Literal["cut", "blur", "flash", "fade_black"] | None = None

    @model_validator(mode="after")
    def complete(self):
        if not WHERE.fullmatch(self.where):
            raise ValueError("where không hợp lệ")
        need = {"set_text": self.text, "add_text": self.text, "show_scene": self.scene, "transition": self.kind,
                "style_text": self.color or self.size or self.position or self.layer or self.case}
        if self.do in need and not need[self.do]:
            raise ValueError("thiếu thông tin")
        if self.do == "cut_range" and not re.fullmatch(r"time:[\d.]+-[\d.]+", self.where):
            raise ValueError("cần khoảng thời gian")
        return self


@dataclass
class Context:
    transcript: Transcript
    scenes: dict[tuple[str, str], Scene]
    selected: tuple[str, str] | None  # ("text" | "clip", id) người dùng đang chọn
    layout: object
    faces: object  # hàm tra khung mặt theo thời gian nguồn
    original: Timeline  # bản dựng đầu tiên, để trả chữ về kiểu video mẫu


@dataclass
class Outcome:
    timeline: Timeline
    done: list[str] = field(default_factory=list)  # mô tả từng việc đã làm
    warnings: list[str] = field(default_factory=list)  # lý do phải hỏi lại trước khi áp dụng


def run(timeline: Timeline, commands: list[Command], context: Context) -> Outcome:
    """Áp dụng lần lượt mọi lệnh lên một bản sao. Một lệnh không làm được thì không lệnh nào được áp dụng."""
    out = Outcome(timeline.model_copy(deep=True))
    for command in commands:
        _DO[command.do](out, command, context)
    drop_unused_styles(out.timeline)
    out.timeline = Timeline.model_validate(out.timeline.model_dump())
    return out


# ---------- Tìm chỗ cần sửa ----------

def plain(text: str) -> str:
    """Chữ thường, bỏ dấu câu, để so khớp nội dung."""
    return " ".join(re.sub(r"[^\w\s]", " ", unicodedata.normalize("NFC", text).lower()).split())


def words_of(text: Text) -> str:
    return " ".join(w.text for w in text.words)


def times(where: str) -> tuple[float, float]:
    a, _, b = where[5:].partition("-")
    return float(a), float(b or a)


def spoken(timeline: Timeline, context: Context) -> list[tuple[float, float, Phrase]]:
    """Các câu còn lại trên timeline: (đầu, cuối, câu)."""
    found = []
    for phrase in context.transcript.phrases:
        a, b = to_timeline(timeline.speech, phrase.start), to_timeline(timeline.speech, phrase.end)
        if b - a > 0.15:
            found.append((snap(a), snap(b), phrase))
    return found


_TOPICS = {"price": "price", "legal": "legal", "contact": "contact"}


def find_texts(timeline: Timeline, where: str, context: Context) -> list[tuple[Text, set[int]]]:
    """Các cụm chữ khớp, kèm số thứ tự những từ được nhắm tới."""
    texts = timeline.texts
    everything = [(t, set(range(len(t.words)))) for t in texts]
    if not texts:
        raise CommandError("Video chưa có chữ nào.")
    if where == "all":
        return everything
    if where in ("title", "caption"):
        layer = "behind_person" if where == "title" else "front"
        found = [x for x in everything if x[0].layer == layer]
        if not found:
            raise CommandError("Không có chữ lớn nào sau lưng người." if where == "title" else "Không có phụ đề nào.")
        return found
    if where == "selected":
        if not context.selected or context.selected[0] != "text":
            raise CommandError("Hãy bấm chọn cụm chữ trên timeline rồi nhắn lại.")
        return [x for x in everything if x[0].id == context.selected[1]]
    if where in ("first", "last"):
        return [everything[0 if where == "first" else -1]]
    if where == "middle":
        a, b = timeline.duration / 3, timeline.duration * 2 / 3
        found = [x for x in everything if x[0].end > a and x[0].start < b]
    elif where.startswith("time:"):
        a, b = times(where)
        found = [x for x in everything if x[0].start < b + 0.05 and x[0].end > a]
    else:
        # Theo nội dung: khớp đúng từ trên hình, trước hết là cụm người dùng nhắc.
        if where.startswith("text:"):
            patterns = [re.compile(rf"(?<!\w){re.escape(plain(where[5:]))}(?!\w)")]
        elif where == "price":
            patterns = [re.compile(r"\d[\d., ]*(?:tỷ|tỉ|triệu)(?: \d+)?|(?<!đánh )\bgiá\b(?: bán)?|(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười) (?:tỷ|tỉ)(?: \w+)?")]
        elif where == "legal":
            patterns = [re.compile(r"sổ (?:hồng|đỏ|riêng)(?: riêng)?|pháp lý|công chứng|hoàn công")]
        elif where == "contact":
            patterns = [re.compile(r"liên hệ|gọi|nhắn tin|zalo")]
        else:
            patterns = [re.compile(rf"(?<!\w){re.escape(SCENE_LABELS[where[6:]].lower().split(',')[0])}(?!\w)")]
        found = []
        for text in texts:
            hit, line, starts = set(), "", []
            for word in text.words:
                line += " " if line else ""
                starts.append(len(line))
                line += plain(word.text)
            for m in (m for p in patterns for m in p.finditer(line)):
                hit |= {i for i, s in enumerate(starts) if s < m.end() and s + len(plain(text.words[i].text)) > m.start()}
            if hit:
                found.append((text, hit))
    if not found:
        raise CommandError(f"Không thấy chữ nào {describe(where)} trên hình.")
    return found


def find_spans(timeline: Timeline, where: str, context: Context) -> list[tuple[float, float]]:
    """Các khoảng thời gian trên timeline mà lệnh nhắm tới."""
    phrases, total = spoken(timeline, context), timeline.duration
    if where == "all":
        return [(0.0, total)]
    if where == "first":
        return [(0.0, phrases[0][1] if phrases else min(3, total))]
    if where == "last":
        return [(phrases[-1][0] if phrases else max(0, total - 3), total)]
    if where == "middle":
        return [(snap(total / 3), snap(total * 2 / 3))]
    if where == "selected":
        if not context.selected:
            raise CommandError("Hãy bấm chọn đoạn hình trên timeline rồi nhắn lại.")
        items = timeline.clips if context.selected[0] == "clip" else timeline.texts
        return [(x.start, x.end) for x in items if x.id == context.selected[1]]
    if where.startswith("time:"):
        a, b = times(where)
        if a >= total:
            raise CommandError(f"Video chỉ dài {total:.1f} giây.")
        if a == b:
            clip = next(c for c in timeline.clips if a < c.end)
            return [(clip.start, clip.end)]
        return [(snap(a), snap(min(b, total)))]
    if where.startswith("text:"):
        spans = [(a, b) for a, b, p in phrases if plain(where[5:]) in plain(p.text)]
    elif where in ("title", "caption"):
        spans = [(t.start, t.end) for t, _ in find_texts(timeline, where, context)]
    else:
        topic = _TOPICS.get(where) or where[6:]
        spans = [(a, b) for a, b, p in phrases if topic_of(p.text) == topic]
    if not spans:
        raise CommandError(f"Không thấy đoạn nào {describe(where)}.")
    return spans


def describe_part(where: str) -> str:
    """Như describe, nhưng cho đoạn video thay vì chữ."""
    words = describe(where)
    return f"ở đoạn {words}" if words.startswith(("nói", "có", "đang")) else words


def describe(where: str) -> str:
    fixed = {"all": "trong cả video", "first": "ở đoạn đầu", "middle": "ở đoạn giữa", "last": "ở đoạn cuối", "title": "sau lưng người",
             "caption": "của phụ đề", "price": "nói về giá", "legal": "nói về pháp lý", "contact": "nói về liên hệ", "selected": "đang chọn"}
    if where in fixed:
        return fixed[where]
    if where.startswith("scene:"):
        return f"nói về {SCENE_LABELS[where[6:]].lower()}"
    if where.startswith("text:"):
        return f"có \"{where[5:]}\""
    a, b = times(where)
    return f"lúc {a:g} giây" if a == b else f"từ {a:g} đến {b:g} giây"


# ---------- Chữ ----------

_FACTS = re.compile(r"\d|\b(?:tỷ|tỉ|triệu|giá|sổ|pháp lý|quy hoạch|công chứng|diện tích|mặt tiền|lộ giới)\b")


def _set_text(out: Outcome, c: Command, context: Context):
    if re.search(r"\[.+?\]", c.text):
        raise CommandError(f"Câu mẫu còn chỗ trống {re.search(r'\[.+?\]', c.text).group()}. Hãy nhắn lại với thông tin thật của căn nhà.")
    found = find_texts(out.timeline, c.where, context)
    # Đoạn đầu gồm nhiều cụm nhỏ: thay cả câu mở đầu, không chỉ vài từ đầu.
    if c.where in ("first", "last"):
        a, b = find_spans(out.timeline, c.where, context)[0]
        group = [t for t in out.timeline.texts if t.start < b - 0.05 and t.end > a + 0.05 and t.layer == "front"] or [found[0][0]]
        if any(t.start <= a + 0.3 for t in group) or c.where == "last":
            found = [(t, set(range(len(t.words)))) for t in group]
    elif len(found) > 1:
        raise CommandError(f"Có {len(found)} chỗ chữ {describe(c.where)}. Hãy bấm chọn đúng cụm chữ rồi nhắn lại.")
    texts = [t for t, _ in found]
    old = " ".join(words_of(t) for t in texts)
    text, hit = found[0]
    whole = len(texts) > 1 or len(hit) == len(text.words) or c.where in ("selected", "first", "last") or c.where.startswith("time:")
    tokens = c.text.split()
    old_words = [text.words[i].text for i in sorted(hit)]
    if not whole or text.layer == "behind_person":  # chữ cũ viết hoa hết thì chữ thay vào cũng vậy
        if "".join(old_words).isupper():
            tokens = [w.upper() for w in tokens]
    if whole:
        end = texts[-1].end
        text.words = spread(tokens, text.start, max(text.start + 0.1, min(end, text.start + max(0.6, 0.3 * len(tokens)))))
        text.end = end
        gone = {t.id for t in texts[1:]}
        out.timeline.texts = [t for t in out.timeline.texts if t.id not in gone]
    else:  # chỉ thay cụm từ được nhắc, giữ các từ khác và kiểu nhấn
        low, high = min(hit), max(hit)
        fresh = spread(tokens, text.words[low].start, text.words[high].end)
        for word in fresh:
            word.style = text.words[low].style
        text.words[low:high + 1] = fresh
    place(out.timeline, text, context.layout, context.faces)
    out.done.append(f"Đổi chữ \"{old}\" thành \"{words_of(text)}\".")
    said = plain(" ".join(p.text for p in context.transcript.phrases))
    if _FACTS.search(plain(old)):
        out.warnings.append(f"Chữ cũ \"{old}\" có thông tin nhà đất (giá, số liệu hoặc pháp lý).")
    if _FACTS.search(plain(c.text)) and plain(c.text) not in said:
        out.warnings.append(f"\"{c.text}\" có thông tin mà lời dẫn không nói đúng như vậy. Hãy chắc là thông tin đúng.")


def derive(timeline: Timeline, style_id: str, c: Command) -> str:
    """Kiểu chữ mới dựa trên kiểu có sẵn, chỉ khác màu hoặc cách viết. Kiểu gốc không bị đổi."""
    base = next(s for s in timeline.styles if s.id == style_id)
    style: TextStyle = base.model_copy(deep=True)

    def mine(attr, value):
        attr.value, attr.confidence, attr.source = value, 1, "user"
    if c.color:
        mine(style.color, COLORS[c.color])
        mine(style.gradient, None)
    if c.case:
        mine(style.letter_case, "upper" if c.case == "upper" else "mixed")
    look = style.model_dump(exclude={"id", "name", "samples", "screen_time"})
    for other in timeline.styles:
        if other.model_dump(exclude={"id", "name", "samples", "screen_time"}) == look:
            return other.id
    number = 1 + max((int(m[1]) for s in timeline.styles if (m := re.fullmatch(r"sua-(\d+)", s.id))), default=0)
    root = base.name.split(" (")[0]
    style.id, style.samples = f"sua-{number}", []
    style.name = f"{root[:40]} ({', '.join(filter(None, [COLOR_NAMES.get(c.color), {'upper': 'in hoa', 'normal': 'viết thường'}.get(c.case)]))})"
    timeline.styles.append(style)
    return style.id


def drop_unused_styles(timeline: Timeline) -> None:
    used = {t.style for t in timeline.texts} | {w.style for t in timeline.texts for w in t.words}
    timeline.styles = [s for s in timeline.styles if not s.id.startswith("sua-") or s.id in used]


def _style_text(out: Outcome, c: Command, context: Context):
    found = find_texts(out.timeline, c.where, context)
    if c.color or c.case:
        for text, hit in found:
            if len(hit) == len(text.words):
                text.style, plain_words = derive(out.timeline, text.style, c), text.words
                for word in plain_words:
                    word.style = derive(out.timeline, word.style, c) if word.style else None
            else:
                for i in hit:
                    text.words[i].style = derive(out.timeline, text.words[i].style or text.style, c)
    changes = [f"màu {COLOR_NAMES[c.color]}"] if c.color else []
    if c.case:
        changes.append("viết hoa hết" if c.case == "upper" else "viết thường như câu")
    if c.size:
        factor = {"bigger": 1.25, "smaller": 0.8}.get(c.size) or c.size / 100
        for text, _ in found:
            text.scale = round(min(8, max(0.2, text.scale * factor)), 2)
        changes.append(f"{'to' if factor > 1 else 'nhỏ'} {'lên' if factor > 1 else 'lại'} còn {factor:.0%}" if factor < 1 else f"to lên {factor:.0%}")
    if c.layer:
        for text, _ in found:
            text.layer = "front" if c.layer == "front" else "behind_person"
        changes.append("nằm trước người" if c.layer == "front" else "nằm sau lưng người")
    if c.position:
        for text, _ in found:
            _, h = context.layout.extent(out.timeline, text)
            text.y = {"top": SAFE[1] + h / 2, "middle": 0.5, "bottom": SAFE[3] - h / 2, "up": max(0, text.y - 0.08), "down": min(1, text.y + 0.08)}[c.position]
        changes.append({"top": "lên trên cùng", "middle": "ra giữa", "bottom": "xuống dưới", "up": "cao hơn", "down": "thấp hơn"}[c.position])
    if c.size or c.layer or c.position:
        moved = 0
        for text, _ in found:
            if text.layer == "front":
                before = text.y
                place(out.timeline, text, context.layout, context.faces)
                moved += abs(before - text.y) > 0.02
        if moved and c.position:
            changes.append(f"có {moved} cụm được dời thêm để không che mặt hoặc ra ngoài vùng an toàn")
    name = f"{len(found)} cụm chữ {describe(c.where)}" if len(found) > 1 else f"Chữ \"{words_of(found[0][0])}\""
    out.done.append(f"{name}: {', '.join(changes)}.")


def _delete_text(out: Outcome, c: Command, context: Context):
    found = find_texts(out.timeline, c.where, context)
    gone, partly = set(), 0
    for text, hit in found:
        if len(hit) == len(text.words) or c.where.startswith("time:"):
            gone.add(text.id)
        else:
            text.words = [w for i, w in enumerate(text.words) if i not in hit]
            partly += 1
    out.done.append(f"Xóa {len(found)} chỗ chữ {describe(c.where)}: " + ", ".join(f"\"{words_of(t)}\"" for t, _ in found[:4] if t.id in gone or partly) + ".")
    out.timeline.texts = [t for t in out.timeline.texts if t.id not in gone]
    if len(gone) > 3:
        out.warnings.append(f"Sẽ xóa {len(gone)} cụm chữ.")


def _add_text(out: Outcome, c: Command, context: Context):
    tl = out.timeline
    a, b = times(c.where) if c.where.startswith("time:") else find_spans(tl, c.where, context)[0]
    if a >= tl.duration - 0.2:
        raise CommandError(f"Video chỉ dài {tl.duration:.1f} giây.")
    start = snap(a)
    end = snap(min(tl.duration, b if b - a >= 0.5 and c.where != "all" else a + 2.5))
    used = [t.style for t in tl.texts if t.layer == "front"]
    style = max(set(used), key=used.count) if used else tl.styles[0].id
    taken, n = {t.id for t in tl.texts}, len(tl.texts) + 1
    while f"t{n}" in taken:
        n += 1
    words = [w.model_copy(update={"start": start}) for w in spread(c.text.split(), start, end)]
    text = Text(id=f"t{n}", start=start, end=end, style=style, x=0.5, y=0.3, words=words)
    place(tl, text, context.layout, context.faces)
    # Tránh đè lên phụ đề đang hiện cùng lúc.
    _, h = context.layout.extent(tl, text)
    for other in (t for t in tl.texts if t.layer == "front" and t.start < end and t.end > start):
        _, oh = context.layout.extent(tl, other)
        if abs(other.y - text.y) < (h + oh) / 2:
            text.y = round(max(SAFE[1] + h / 2, other.y - (h + oh) / 2 - 0.01), 3)
    tl.texts.append(text)
    tl.texts.sort(key=lambda t: t.start)
    out.done.append(f"Thêm chữ \"{c.text}\" từ {start:.1f} đến {end:.1f} giây.")
    if _FACTS.search(plain(c.text)) and plain(c.text) not in plain(" ".join(p.text for p in context.transcript.phrases)):
        out.warnings.append(f"\"{c.text}\" có thông tin mà lời dẫn không nói đúng như vậy. Hãy chắc là thông tin đúng.")


def _like_sample(out: Outcome, c: Command, context: Context):
    """Trả kiểu, cỡ và vị trí chữ về đúng phong cách video mẫu, vẫn tránh mặt."""
    texts = [t for t, _ in find_texts(out.timeline, c.where, context)]
    if c.where in ("first", "last"):
        a, b = find_spans(out.timeline, c.where, context)[0]
        texts = [t for t in out.timeline.texts if t.start < b and t.end > a] or texts
    known = {s.id: s for s in out.timeline.styles}
    main = next((t for t in context.original.texts if t.layer == "front"), None)
    before = {t.id: t for t in context.original.texts}
    changed = 0
    for text in texts:
        first, old = before.get(text.id), text.model_dump()
        if first:
            text.style, text.layer, text.scale, text.x, text.y = first.style, first.layer, first.scale, first.x, first.y
            accents = {plain(w.text): w.style for w in first.words if w.style}
            for word in text.words:
                word.style = accents.get(plain(word.text))
        elif main:
            text.style, text.scale, text.x, text.y, text.layer = main.style, 1, main.x, main.y, "front"
        for style in context.original.styles:
            if style.id not in known:
                out.timeline.styles.append(style.model_copy(deep=True))
                known[style.id] = style
        if text.layer == "front":
            place(out.timeline, text, context.layout, context.faces)
        changed += text.model_dump() != old
    if not changed:
        raise CommandError("Chữ ở đó đã đúng kiểu đo được từ video mẫu. Muốn chỉnh thêm, hãy nói rõ: màu, cỡ, vị trí, "
                           "hoặc sửa phong cách ở trang Phong cách rồi dựng lại.")
    out.done.append(f"Đưa {changed} cụm chữ {describe(c.where)} về kiểu của video mẫu, không che mặt.")


# ---------- Hình ----------

def replace_range(tl: Timeline, start: float, end: float, fresh: list[Clip]) -> None:
    """Thay hình trong khoảng này; phần còn lại của các đoạn hai bên giữ nguyên."""
    result: list[Clip] = []
    for clip in tl.clips:
        if clip.start < start - 1e-3:
            result.append(clip.model_copy(update={"end": min(clip.end, start)}))
        if clip.start < end - 1e-3 and clip.end >= end - 1e-3:
            result += fresh
        if clip.end > end + 1e-3:
            at = max(clip.start, end)
            keep = clip.start >= end - 1e-3
            result.append(clip.model_copy(update={"start": at, "source_start": round(clip.source_start + at - clip.start, 3),
                                                  "transition": clip.transition if keep else fresh[-1].transition if fresh else "cut"}))
    tl.clips = result
    renumber(tl)


def renumber(tl: Timeline) -> None:
    seen: set[str] = set()
    for clip in tl.clips:
        if clip.id in seen or clip.id == "x":
            n = 1
            while f"c{n}" in seen or any(c.id == f"c{n}" for c in tl.clips):
                n += 1
            clip.id = f"c{n}"
        seen.add(clip.id)


def settle(tl: Timeline, start: float, end: float) -> tuple[float, float]:
    """Dời hai đầu khoảng về điểm cắt gần đó, để không để lại mẩu hình ngắn hơn nửa giây."""
    edges = [0.0, *(c.end for c in tl.clips)]
    near = [min(edges, key=lambda e: abs(e - v)) for v in (start, end)]
    a, b = (n if abs(n - v) < 0.5 else v for n, v in zip(near, (start, end)))
    return (a, b) if b - a >= 0.3 else (start, end)


def usual_transition(tl: Timeline) -> str:
    kinds = [c.transition for c in tl.clips[1:] if c.transition != "cut"]
    return max(set(kinds), key=kinds.count) if kinds else "cut"


def _show_scene(out: Outcome, c: Command, context: Context):
    tl, name = out.timeline, SCENE_LABELS[c.scene].lower()
    usable = [(k, s) for k, s in context.scenes.items() if s.label == c.scene]
    if not usable:
        raise CommandError(f"Dự án chưa có cảnh {name}. Hãy tải thêm clip, hoặc sửa loại cảnh ở trang Lời dẫn và ghép cảnh.")
    if c.where == "all":
        raise CommandError(f"Bạn muốn chèn cảnh {name} ở đoạn nào? Ví dụ: \"chèn cảnh {name} ở giây 5\" hoặc \"ở đoạn cuối\".")
    total = 0.0
    for start, end in find_spans(tl, c.where, context):
        start, end = settle(tl, start, end)
        playing = {(k.source, k.scene_id) for k in tl.clips if k.end <= start or k.start >= end}
        usable.sort(key=lambda x: (x[0] in playing, not x[1].sure, -x[1].quality))
        fresh, at = [], start
        for key, scene in usable:
            length = snap(min(end - at, scene.end - scene.start))
            if length < 0.3:
                continue
            fresh.append(Clip(id="x", source=key[0], scene_id=key[1], start=at, end=snap(at + length), source_start=scene.start,
                              transition=usual_transition(tl) if at > 0 else "cut"))
            at = fresh[-1].end
            if end - at < 0.3:
                break
        if not fresh:
            raise CommandError(f"Cảnh {name} quá ngắn cho đoạn này.")
        if end - at < 0.3 and end - at > 0:  # phần lẻ quá ngắn: để hình cũ nối tiếp
            end = at
        replace_range(tl, start, at, fresh)
        total += at - start
        if end - at >= 0.3:
            out.done.append(f"Cảnh {name} chỉ đủ tới {at:.1f} giây, phần sau giữ hình cũ.")
    out.done.insert(max(0, len(out.done) - 1) if out.done and "chỉ đủ" in out.done[-1] else len(out.done),
                    f"Chèn cảnh {name} {describe_part(c.where)} ({total:.1f} giây).")


def _show_presenter(out: Outcome, c: Command, context: Context):
    tl = out.timeline
    if c.where.startswith("scene:"):
        # "Bỏ cảnh bếp": mọi đoạn đang chiếu cảnh đó; không có thì hiểu là đoạn nói về nơi đó.
        label = c.where[6:]
        spans = [(k.start, k.end) for k in tl.clips if (s := context.scenes.get((k.source, k.scene_id))) and s.label == label]
        spans = spans or find_spans(tl, c.where, context)
    else:
        spans = [settle(tl, *s) for s in find_spans(tl, c.where, context)]
    house = [k for k in tl.clips if k.source != tl.presenter and any(k.start < b - 1e-3 and k.end > a + 1e-3 for a, b in spans)]
    if not house:
        raise CommandError(f"Hình {describe_part(c.where)} vốn đã là người dẫn.")
    for a, b in spans:
        parts = [Clip(id="x", source=tl.presenter, start=x, end=y, source_start=round(s, 3)) for x, y, s in presenter_parts(tl.speech, a, b)]
        if a > 0 and parts:
            parts[0].transition = next((k.transition for k in tl.clips if abs(k.start - a) < 1e-3), "cut")
        replace_range(tl, a, b, parts)
    place_name = f"cảnh {SCENE_LABELS[c.where[6:]].lower()}" if c.where.startswith("scene:") else f"cảnh nhà {describe_part(c.where)}"
    out.done.append(f"Thay {len(house)} đoạn {place_name} bằng hình người dẫn.")
    if len(house) > 3:
        out.warnings.append(f"Sẽ bỏ {len(house)} đoạn cảnh nhà.")


def _transition(out: Outcome, c: Command, context: Context):
    tl = out.timeline
    if c.where == "all":
        targets = [k for a, k in zip(tl.clips, tl.clips[1:]) if (a.source, a.scene_id) != (k.source, k.scene_id) or k.transition != "cut"]
    elif c.where.startswith("time:") and (t := times(c.where))[0] == t[1]:
        targets = [min(tl.clips[1:], key=lambda k: abs(k.start - t[0]), default=None)]
        targets = [k for k in targets if k and abs(k.start - t[0]) <= 1.5]
    else:
        spans = find_spans(tl, c.where, context)
        targets = [k for k in tl.clips[1:] if any(a - 0.05 <= k.start <= b + 0.05 for a, b in spans)]
    if not targets:
        raise CommandError(f"Không có điểm chuyển cảnh nào {describe_part(c.where)}.")
    for clip in targets:
        clip.transition = c.kind
    out.done.append(f"Đổi {len(targets)} chuyển cảnh {describe_part(c.where)} thành {TRANSITION_NAMES[c.kind]}.")


# ---------- Cắt thời lượng ----------

def remove_spans(tl: Timeline, spans: list[tuple[float, float]]) -> None:
    """Bỏ các khoảng này khỏi cả hình, tiếng và chữ; phần sau dồn lên."""
    spans = sorted((snap(a), snap(b)) for a, b in spans)

    def moved(t):
        return snap(t - sum(max(0, min(t, b) - a) for a, b in spans if a < t))

    def kept(start, end):
        at = start
        for a, b in spans:
            if b <= at or a >= end:
                continue
            if a > at:
                yield at, a
            at = max(at, b)
        if at < end:
            yield at, end
    tl.speech = [Speech(start=moved(a), end=moved(b), source_start=round(p.source_start + a - p.start, 4))
                 for p in tl.speech for a, b in kept(p.start, p.end) if b - a >= 1 / FPS - 1e-3]
    clips = []
    for clip in tl.clips:
        parts = [(a, b) for a, b in kept(clip.start, clip.end) if b - a >= 1 / FPS - 1e-3]
        if clip.source != tl.presenter and parts:  # cảnh nhà không cần khớp tiếng: rút ngắn chứ không nhảy hình
            clips.append(clip.model_copy(update={"start": moved(parts[0][0]), "end": moved(parts[-1][1])}))
            continue
        for i, (a, b) in enumerate(parts):
            clips.append(clip.model_copy(update={"start": moved(a), "end": moved(b), "source_start": round(clip.source_start + a - clip.start, 3),
                                                 "transition": clip.transition if i == 0 and a == clip.start else "cut"}))
    tl.clips = clips
    renumber(tl)
    texts = []
    for text in tl.texts:
        text.start, text.end = moved(text.start), moved(text.end)
        text.words = [w for w in text.words if not any(a <= w.start and w.end <= b for a, b in spans)] if text.end - text.start >= 0.1 else []
        for word in text.words:
            word.start, word.end = moved(word.start), moved(word.end)
        if text.words:
            texts.append(text)
    tl.texts, tl.duration = texts, tl.speech[-1].end if tl.speech else 0


def _cut_silence(out: Outcome, c: Command, context: Context):
    tl = out.timeline
    windows = find_spans(tl, c.where, context)
    source_end = max(p.source_start + p.end - p.start for p in tl.speech)
    # Phần giữ lại nếu cắt mọi khoảng lặng; mọi thứ ngoài phần này là khoảng lặng.
    keep = [(p.source_start, p.source_start + p.end - p.start) for p in
            keep_speech(source_end, [s.model_copy(update={"end": min(s.end, source_end)}) for s in context.transcript.silences if s.start < source_end], True)]
    spans = []
    for part in tl.speech:
        at, limit = part.source_start, part.source_start + part.end - part.start
        for a, b in [*keep, (limit, limit)]:
            if (gap := min(a, limit)) - at >= 0.1:
                start = part.start + at - part.source_start
                spans.append((start, start + gap - at))
            at = max(at, b)
    spans = [(a, b) for a, b in spans if any(a >= x - 0.05 and b <= y + 0.05 for x, y in windows)]
    if not spans:
        raise CommandError(f"Không còn khoảng lặng nào đáng cắt {describe_part(c.where)}.")
    before = tl.duration
    remove_spans(tl, spans)
    out.done.append(f"Cắt {len(spans)} khoảng lặng {describe_part(c.where)}, video ngắn đi {before - tl.duration:.1f} giây. Không cắt vào lời nói.")


def _cut_range(out: Outcome, c: Command, context: Context):
    tl = out.timeline
    a, b = times(c.where)
    b = min(b, tl.duration)
    if b - a < 0.1 or tl.duration - (b - a) < 1:
        raise CommandError(f"Không cắt được khoảng này. Video dài {tl.duration:.1f} giây.")
    lost = [w.text for _, _, p in spoken(tl, context) for w in p.words
            if (x := to_timeline(tl.speech, w.start)) < b and to_timeline(tl.speech, w.end) > a and x >= a - 0.3]
    remove_spans(tl, [(a, b)])
    out.done.append(f"Cắt bỏ {describe_part(c.where)}, video còn {tl.duration:.1f} giây.")
    if lost:
        out.warnings.append(f"Sẽ mất lời nói: \"{' '.join(lost)}\".")


_DO = {"set_text": _set_text, "style_text": _style_text, "delete_text": _delete_text, "add_text": _add_text, "like_sample": _like_sample,
       "show_scene": _show_scene, "show_presenter": _show_presenter, "transition": _transition, "cut_silence": _cut_silence, "cut_range": _cut_range}
