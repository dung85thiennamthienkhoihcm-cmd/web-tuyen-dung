"""Các thao tác sửa timeline. Mỗi thao tác là hàm thuần: nhận timeline, trả timeline mới đã kiểm tra hợp lệ."""
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .content import Scene
from .dna import Unit
from .timeline import (FPS, Clip, Seconds, Text, TextWord, Timeline, TransitionKind, presenter_clips, presenter_parts, snap)

Words = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]


class EditError(Exception):
    """Thao tác không thực hiện được, có thông báo cho người dùng."""


class Op(BaseModel):
    model_config = ConfigDict(extra="forbid")


class EditText(Op):
    op: Literal["edit_text"]
    id: str
    text: Words | None = None
    start: Seconds | None = None
    end: Seconds | None = None
    style: str | None = None
    x: Unit | None = None
    y: Unit | None = None
    scale: Annotated[float, Field(ge=0.2, le=8)] | None = None
    layer: Literal["front", "behind_person"] | None = None


class AddText(Op):
    op: Literal["add_text"]
    text: Words
    start: Seconds
    end: Seconds


class DeleteText(Op):
    op: Literal["delete_text"]
    id: str


class SetClip(Op):
    op: Literal["set_clip"]
    id: str
    choice: str  # "presenter" hoặc "<clip>:<cảnh>"


class SetTransition(Op):
    op: Literal["set_transition"]
    id: str
    kind: TransitionKind


class MoveCut(Op):
    """Dời điểm cắt đầu đoạn này."""
    op: Literal["move_cut"]
    id: str
    start: Seconds


class SplitClip(Op):
    op: Literal["split_clip"]
    at: Seconds


Edit = Annotated[Union[EditText, AddText, DeleteText, SetClip, SetTransition, MoveCut, SplitClip], Field(discriminator="op")]


def apply(timeline: Timeline, edit: Edit, scenes: dict[tuple[str, str], Scene]) -> Timeline:
    result = _HANDLERS[edit.op](timeline.model_copy(deep=True), edit, scenes)
    try:
        return Timeline.model_validate(result.model_dump())
    except ValueError as e:
        raise EditError(e.errors()[0]["msg"].removeprefix("Value error, ") if hasattr(e, "errors") else str(e))


def _find(items, item_id, name):
    found = next((i for i, x in enumerate(items) if x.id == item_id), None)
    if found is None:
        raise EditError(f"Không còn {name} này, có thể vừa bị xóa.")
    return found


def _new_id(items, prefix: str) -> str:
    taken, n = {x.id for x in items}, len(items) + 1
    while f"{prefix}{n}" in taken:
        n += 1
    return f"{prefix}{n}"


def spread(tokens: list[str], start: float, end: float) -> list[TextWord]:
    total, at, words = sum(len(t) + 1 for t in tokens), start, []
    for token in tokens:
        step = (end - start) * (len(token) + 1) / total
        words.append(TextWord(text=token, start=round(at, 3), end=round(at + step, 3)))
        at += step
    return words


def _edit_text(tl: Timeline, e: EditText, _scenes):
    text = tl.texts[_find(tl.texts, e.id, "chữ")]
    if e.text is not None:
        tokens = e.text.split()
        if len(tokens) == len(text.words):
            for word, token in zip(text.words, tokens):
                word.text = token
        else:  # số từ đổi: chia lại thời gian, giữ kiểu nhấn cho từ còn nguyên
            styles = {w.text: w.style for w in text.words}
            text.words = spread(tokens, text.words[0].start, text.words[-1].end)
            for word in text.words:
                word.style = styles.get(word.text)
    if e.start is not None or e.end is not None:
        start, end = snap(text.start if e.start is None else e.start), snap(min(tl.duration, text.end if e.end is None else e.end))
        if end - start < 2 / FPS:
            raise EditError("Chữ phải hiện ít nhất một phần mười giây.")
        moved = start - text.start
        if e.start is not None and e.end is not None and abs((end - start) - (text.end - text.start)) < 0.02:
            for word in text.words:  # dời cả cụm
                word.start, word.end = max(0, round(word.start + moved, 3)), max(0, round(word.end + moved, 3))
        else:
            for word in text.words:
                word.start = min(max(word.start, start), end)
                word.end = min(max(word.end, word.start), end)
            if moved < 0:
                text.words[0].start = start
        text.start, text.end = start, end
    if e.style is not None:
        text.style = e.style
        for word in text.words:
            word.style = None
    for key in ("x", "y", "scale", "layer"):
        if (value := getattr(e, key)) is not None:
            setattr(text, key, value)
    return tl


def _add_text(tl: Timeline, e: AddText, _scenes):
    start, end = snap(e.start), snap(min(e.end, tl.duration))
    if end - start < 2 / FPS:
        raise EditError("Chữ phải hiện ít nhất một phần mười giây.")
    used = [t.style for t in tl.texts]
    style = max(set(used), key=used.count) if used else tl.styles[0].id
    look = next(s for s in tl.styles if s.id == style)
    tl.texts.append(Text(id=_new_id(tl.texts, "t"), start=start, end=end, style=style, x=0.5, y=look.y.value,
                         words=[w.model_copy(update={"start": start}) for w in spread(e.text.split(), start, end)]))
    return tl


def _delete_text(tl: Timeline, e: DeleteText, _scenes):
    del tl.texts[_find(tl.texts, e.id, "chữ")]
    return tl


def _set_clip(tl: Timeline, e: SetClip, scenes):
    i = _find(tl.clips, e.id, "đoạn hình")
    clip = tl.clips[i]
    if e.choice == "presenter":
        new = presenter_clips(tl, clip)
        taken = {c.id for c in tl.clips if c is not clip}
        for part in new[1:]:
            while part.id in taken:
                part.id += "z"
            taken.add(part.id)
        tl.clips[i:i + 1] = new
        return tl
    source, _, scene_id = e.choice.partition(":")
    scene = scenes.get((source, scene_id))
    if scene is None:
        raise EditError("Cảnh này không còn trong dự án.")
    length = clip.end - clip.start
    if scene.end - scene.start < length - 0.05:
        raise EditError(f"Cảnh này chỉ dài {scene.end - scene.start:.1f} giây, ngắn hơn đoạn hình ({length:.1f} giây). "
                        "Hãy tách đoạn hình ra hoặc chọn cảnh khác.")
    tl.clips[i] = Clip(id=clip.id, source=source, scene_id=scene_id, start=clip.start, end=clip.end,
                       source_start=scene.start, transition=clip.transition)
    return tl


def _set_transition(tl: Timeline, e: SetTransition, _scenes):
    i = _find(tl.clips, e.id, "đoạn hình")
    if i == 0:
        raise EditError("Đoạn đầu tiên không có chuyển cảnh.")
    tl.clips[i].transition = e.kind
    return tl


def _move_cut(tl: Timeline, e: MoveCut, scenes):
    i = _find(tl.clips, e.id, "đoạn hình")
    if i == 0:
        raise EditError("Không dời được điểm đầu của video.")
    before, clip, at = tl.clips[i - 1], tl.clips[i], snap(e.start)
    if at - before.start < 0.2 or clip.end - at < 0.2:
        raise EditError("Mỗi đoạn hình phải dài ít nhất 0,2 giây.")
    moved = at - clip.start
    for part, start, end in ((before, before.start, at), (clip, at, clip.end)):
        if part.source == tl.presenter:
            if len(presenter_parts(tl.speech, start, end)) != 1:
                raise EditError("Không kéo người dẫn qua chỗ đã cắt khoảng lặng, vì hình sẽ lệch tiếng.")
        else:
            scene = scenes.get((part.source, part.scene_id))
            if scene is None:
                raise EditError("Cảnh này không còn trong dự án.")
            if part is clip and part.source_start + moved < scene.start - 1e-3:
                part.source_start = scene.start  # hết hình phía trước: bắt đầu từ đầu cảnh
                moved = 0
            begin = part.source_start + (moved if part is clip else 0)
            if begin + end - start > scene.end + 0.05:
                raise EditError("Cảnh này không đủ dài để kéo tới đó.")
    clip.source_start = round(clip.source_start + moved, 3)
    if clip.source == tl.presenter:
        clip.source_start = round(presenter_parts(tl.speech, at, clip.end)[0][2], 3)
    before.end = clip.start = at
    return tl


def _split_clip(tl: Timeline, e: SplitClip, _scenes):
    at = snap(e.at)
    i = next((i for i, c in enumerate(tl.clips) if c.start + 0.2 <= at <= c.end - 0.2), None)
    if i is None:
        raise EditError("Vị trí này quá sát điểm cắt có sẵn.")
    clip = tl.clips[i]
    rest = clip.model_copy(update={"id": _new_id(tl.clips, "c"), "start": at, "transition": "cut",
                                   "source_start": round(clip.source_start + at - clip.start, 3)})
    clip.end = at
    tl.clips.insert(i + 1, rest)
    return tl


_HANDLERS = {"edit_text": _edit_text, "add_text": _add_text, "delete_text": _delete_text, "set_clip": _set_clip,
             "set_transition": _set_transition, "move_cut": _move_cut, "split_clip": _split_clip}
