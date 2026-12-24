"""Vẽ từng khung hình của timeline. Khung xem thử, bản xem nhanh và bản xuất đều đi qua đây nên trông giống nhau."""
import math
import subprocess
import tempfile
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Callable, Iterator

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from .dna import TextStyle
from .fonts import load_font
from .media import SAFE_INPUT, MediaError, tone_map
from .timeline import Clip, Text, Timeline

MAX_WIDTH = 0.88  # bề ngang tối đa của khối chữ


# ---------- Chữ ----------

class Sprite:
    """Hình một từ, màu đã nhân alpha. (x, y) là tâm so với tâm khối chữ, tính bằng điểm ảnh."""
    def __init__(self, image: np.ndarray, x: float, y: float, start: float):
        self.image, self.x, self.y, self.start = image, x, y, start


class Layout:
    def __init__(self, fonts: Path):
        self.fonts = fonts

    def extent(self, timeline: Timeline, text: Text) -> tuple[float, float]:
        """Bề ngang và cao của khối chữ, theo khung hình."""
        _, w, h = self._arrange(timeline, text, timeline.width, timeline.height)
        return w / timeline.width, h / timeline.height

    def _arrange(self, timeline, text, width, height):
        styles = {s.id: s for s in timeline.styles}
        base = min(height, width * 16 / 9)
        items = []
        for word in text.words:
            style = styles[word.style or text.style]
            items.append([word, style, cased(word.text, style.letter_case.value)])
        lead = styles[text.style]
        shrink = 1.0
        for _ in range(2):  # lần hai chạy với cỡ đã thu nhỏ nếu một từ dài hơn khung
            lines, line, used = [], [], 0.0
            widest = 0.0
            for word, style, shown in items:
                em = style.size.value * base * text.scale * shrink
                font = load_font(self.fonts, style.font.value, style.weight.value, max(4, round(em)))
                offsets, w = advance(font, shown, style.tracking.value * em)
                gap = max(font.getlength(" ") + style.tracking.value * em, em * 0.16)
                widest = max(widest, w)
                if line and used + gap + w > MAX_WIDTH * width:
                    lines.append((line, used))
                    line, used = [], 0.0
                x = used + (gap if line else 0)
                line.append((word, style, shown, font, em, offsets, x, w))
                used = x + w
            lines.append((line, used))
            if widest <= MAX_WIDTH * width:
                break
            shrink = MAX_WIDTH * width / widest * 0.99
        placed, y, block = [], 0.0, max(w for _, w in lines)
        for line, w in lines:
            tall = max(em * max(1.0, style.line_height.value) for _, style, _, _, em, *_ in line)
            left = {"left": -block / 2, "center": -w / 2, "right": block / 2 - w}[lead.align.value]
            placed += [(left, y + tall / 2, item) for item in line]
            y += tall
        return [(left, cy - y / 2, item) for left, cy, item in placed], block, y

    def sprites(self, timeline: Timeline, text: Text, width: int, height: int) -> list[Sprite]:
        placed, _, _ = self._arrange(timeline, text, width, height)
        lead = next(s for s in timeline.styles if s.id == text.style)
        angle, result = lead.rotation.value, []
        for left, cy, (word, style, shown, font, em, offsets, x, w) in placed:
            image, dx, dy = draw_word(style, shown, font, em, offsets, w)
            px, py = left + x + w / 2 + dx, cy + dy
            if angle:
                image = rotated(image, angle)
                r = math.radians(angle)
                px, py = px * math.cos(r) - py * math.sin(r), px * math.sin(r) + py * math.cos(r)
            result.append(Sprite(image, px, py, word.start if lead.reveal.value == "word" else text.start))
        return result


def cased(text: str, letters: str) -> str:
    text = unicodedata.normalize("NFC", text)
    return {"upper": text.upper(), "lower": text.lower(), "title": text[:1].upper() + text[1:]}.get(letters, text)


def advance(font, text: str, tracking: float) -> tuple[list[float], float]:
    """Vị trí từng chữ cái (giữ khoảng cách cặp chữ của font) và tổng bề ngang."""
    offsets, x = [], 0.0
    for a, b in zip(text, [*text[1:], ""]):
        offsets.append(x)
        x += font.getlength(a + b) - font.getlength(b) + (tracking if b else 0) if b else font.getlength(a)
    return offsets, x


def draw_word(style: TextStyle, text: str, font, em: float, offsets, w: float):
    stroke = round(style.stroke.value.width * em) if style.stroke.value else 0
    shadow = min(1.0, style.shadow.value * 1.5)
    pad = math.ceil(em * 0.35 + stroke)
    size = (math.ceil(w) + 2 * pad, math.ceil(em * 1.5) + 2 * pad)
    middle = size[1] / 2 + em * 0.36  # đường chân chữ sao cho thân chữ hoa nằm giữa dòng

    def mask(border):
        layer = Image.new("L", size)
        draw = ImageDraw.Draw(layer)
        for letter, x in zip(text, offsets):
            # Vẽ từng chữ rồi lấy giá trị lớn nhất, để chữ khít nhau không đè lên nhau.
            draw.text((pad + x, middle), letter, font=font, fill=255, anchor="ls", stroke_width=border)
        return np.asarray(layer, np.float32) / 255
    fill = mask(0)
    if g := style.gradient.value:
        axis = 1 if g.direction == "horizontal" else 0
        if axis:
            ramp = np.clip((np.arange(size[0]) - pad) / max(1, w), 0, 1)[None, :, None]
        else:
            ramp = np.clip((np.arange(size[1]) - (middle - em * 0.75)) / (em * 0.8), 0, 1)[:, None, None]
        color = bgr(g.start) * (1 - ramp) + bgr(g.end) * ramp
    else:
        color = bgr(style.color.value)
    alpha = fill[..., None]
    rgb = np.broadcast_to(color, (*fill.shape, 3)) * alpha
    if stroke:
        outer = mask(stroke)[..., None]
        rgb = rgb + bgr(style.stroke.value.color) * outer * (1 - alpha)
        alpha = alpha + outer * (1 - alpha)
    if shadow > 0:
        soft = cv2.GaussianBlur(alpha[..., 0], (0, 0), max(0.5, em * 0.06))
        soft = cv2.warpAffine(soft, np.float32([[1, 0, 0], [0, 1, em * 0.04]]), size)[..., None] * shadow
        alpha = alpha + soft * (1 - alpha)
    return np.dstack([rgb, alpha]).astype(np.float32), 0.0, 0.0


def bgr(color: str) -> np.ndarray:
    return np.array([int(color[i:i + 2], 16) for i in (5, 3, 1)], np.float32) / 255


def rotated(image: np.ndarray, angle: float) -> np.ndarray:
    h, w = image.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), -angle, 1)
    c, s = abs(m[0, 0]), abs(m[0, 1])
    nw, nh = math.ceil(h * s + w * c), math.ceil(h * c + w * s)
    m[:, 2] += (nw / 2 - w / 2, nh / 2 - h / 2)
    return cv2.warpAffine(image, m, (nw, nh), flags=cv2.INTER_LINEAR)


def pose(animation, progress: float) -> tuple[float, float, float, float, float]:
    """(độ rõ, tỷ lệ, dx, dy tính theo cỡ chữ, độ nhòe) ở tiến độ 0..1 của hiệu ứng vào."""
    p = min(1.0, max(0.0, progress))
    if animation.kind == "none" or p >= 1:
        return 1, 1, 0, 0, 0
    p = {"linear": p, "ease_out": 1 - (1 - p) ** 3, "ease_in": p ** 3}[animation.easing]
    rest, shown = 1 - p, min(1.0, p * 1.5)
    match animation.kind:
        case "scale_up":
            return shown, 1 - 0.5 * rest, 0, 0, 0
        case "scale_down":
            return shown, 1 + 0.6 * rest, 0, 0, 0
        case "slide_up":
            return shown, 1, 0, 0.7 * rest, 0
        case "slide_down":
            return shown, 1, 0, -0.7 * rest, 0
        case "slide_left":
            return shown, 1, 0.9 * rest, 0, 0
        case "slide_right":
            return shown, 1, -0.9 * rest, 0, 0
        case "blur":
            return shown, 1, 0, 0, 0.3 * rest
    return p, 1, 0, 0, 0


def paste(frame: np.ndarray, image: np.ndarray, cx: float, cy: float, opacity: float, keep: np.ndarray | None) -> None:
    """Đặt chữ lên hình. keep: độ phủ của người dẫn, chữ chìm sau phần đó."""
    h, w = image.shape[:2]
    x, y = round(cx - w / 2), round(cy - h / 2)
    x0, y0, x1, y1 = max(0, x), max(0, y), min(frame.shape[1], x + w), min(frame.shape[0], y + h)
    if x0 >= x1 or y0 >= y1:
        return
    part = image[y0 - y:y1 - y, x0 - x:x1 - x] * opacity
    if keep is not None:
        part = part * (1 - keep[y0:y1, x0:x1, None])
    area = frame[y0:y1, x0:x1]
    area[:] = np.clip(area * (1 - part[..., 3:]) + part[..., :3] * 255, 0, 255).astype(np.uint8)


# ---------- Người dẫn ----------

class Person:
    """MODNet: độ phủ 0..1 của người trên từng điểm ảnh."""
    def __init__(self, folder: Path):
        import onnxruntime

        self._model = onnxruntime.InferenceSession(str(folder / "person_matting.onnx"), providers=["CPUExecutionProvider"])

    def __call__(self, frame: np.ndarray) -> np.ndarray:
        h, w = frame.shape[:2]
        scale = 512 / max(h, w)
        size = tuple(max(32, round(v * scale / 32) * 32) for v in (w, h))
        x = cv2.cvtColor(cv2.resize(frame, size, interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        x = (x.astype(np.float32) / 127.5 - 1).transpose(2, 0, 1)[None]
        return cv2.resize(np.clip(self._model.run(None, {"input": x})[0][0, 0], 0, 1), (w, h), interpolation=cv2.INTER_LINEAR)


@lru_cache(maxsize=1)
def person_model(folder: Path) -> Person:
    return Person(folder)


def find_faces(source: Path, meta: dict, size: tuple[int, int], models: Path, length: float, progress: Callable[[float], None]
               ) -> list[tuple[float, tuple]]:
    """Quét mặt người dẫn hai lần mỗi giây: (giây trong video nguồn, khung mặt 0..1 trên khung thành phẩm)."""
    scale = 640 / max(size)
    w, h = (round(v * scale / 2) * 2 for v in size)
    detector = cv2.FaceDetectorYN.create(str(models / "face_detection.onnx"), "", (w, h), 0.7)
    found = []
    with Reader(source, meta, 0, (w, h), 2) as reader:
        for i in range(math.ceil(length * 2)):
            progress(i / 2 / length)
            _, boxes = detector.detect(reader.next())
            if boxes is not None:
                x, y, bw, bh = max(boxes, key=lambda b: b[2] * b[3])[:4]
                found.append((i / 2, tuple(float(v) for v in (x / w, y / h, (x + bw) / w, (y + bh) / h))))
    return found


def face_lookup(found: list) -> Callable[[float, float], tuple | None]:
    """Hàm tra khung bao mọi vị trí mặt trong một khoảng thời gian nguồn."""
    def lookup(a: float, b: float):
        near = [box for t, box in found if a - 0.5 <= t <= b + 0.5]
        return tuple(f(v) for f, v in zip((min, min, max, max), zip(*near))) if near else None
    return lookup


# ---------- Khung hình nguồn ----------

class Reader:
    """Đọc lần lượt khung hình của một video, đã cắt vừa khung thành phẩm. Hết hình thì giữ khung cuối."""
    def __init__(self, path: Path, meta: dict, start: float, size: tuple[int, int], fps: float, zoom: float = 1):
        w, h = size
        self.size, self._last = size, None
        zw, zh = (math.ceil(v * zoom / 2) * 2 for v in size)
        matrix = "" if meta.get("color_space") or min(meta["width"], meta["height"]) < 700 else ":in_color_matrix=bt709"
        self._errors = tempfile.TemporaryFile()
        self._process = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-nostdin", *SAFE_INPUT, "-ss", f"{max(0, start):.4f}", "-i", str(path), "-map", "0:V:0",
             "-vf", f"fps={fps},scale={zw}:{zh}:force_original_aspect_ratio=increase{matrix},crop={w}:{h}{tone_map(meta)}",
             "-f", "rawvideo", "-pix_fmt", "bgr24", "-"], stdout=subprocess.PIPE, stderr=self._errors)

    def next(self) -> np.ndarray:
        """Khung kế tiếp; người gọi được phép vẽ đè lên."""
        w, h = self.size
        data = self._process.stdout.read(w * h * 3) if self._process.stdout else b""
        if len(data) == w * h * 3:
            self._last = np.frombuffer(data, np.uint8).reshape(h, w, 3)
        elif self._last is None:
            raise MediaError("Không đọc được hình từ một video nguồn. Tệp có thể đã hỏng.")
        return self._last.copy()

    def close(self) -> None:
        self._process.kill()
        self._process.stdout.close()
        self._process.wait()
        self._errors.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


# ---------- Ghép khung ----------

class Composer:
    def __init__(self, timeline: Timeline, sources: dict[str, tuple[Path, dict]], size: tuple[int, int], models: Path):
        """sources: id tệp → (đường dẫn, metadata)."""
        self.timeline, self.sources, self.size, self.models = timeline, sources, size, models
        self._layout = Layout(models)
        self._sprites: dict[str, list[Sprite]] = {}
        self._styles = {s.id: s for s in timeline.styles}
        self._mask: tuple[str, np.ndarray] | None = None

    def open(self, clip: Clip, at: float) -> Reader:
        path, meta = self.sources[clip.source]
        return Reader(path, meta, clip.source_start + at - clip.start, self.size, self.timeline.fps, clip.zoom)

    def frame_at(self, t: float) -> np.ndarray:
        last = self.timeline.duration - 1 / self.timeline.fps
        t = min(max(0.0, t), last)
        clip = next(c for c in self.timeline.clips if t < c.end)
        with self.open(clip, t) as reader:
            return self.draw(reader.next(), t, clip)

    def frames(self) -> Iterator[np.ndarray]:
        fps, total = self.timeline.fps, round(self.timeline.duration * self.timeline.fps)
        clips = iter(self.timeline.clips)
        clip, reader = None, None
        try:
            for n in range(total):
                t = n / fps
                while clip is None or t >= clip.end - 1e-3:
                    if reader:
                        reader.close()
                    clip = next(clips)
                    reader = self.open(clip, t)
                yield self.draw(reader.next(), t, clip)
        finally:
            if reader:
                reader.close()

    def draw(self, frame: np.ndarray, t: float, clip: Clip) -> np.ndarray:
        active = [x for x in self.timeline.texts if x.start <= t + 1e-4 < x.end]
        active.sort(key=lambda x: x.layer == "front")
        keep = None
        if clip.source == self.timeline.presenter and any(x.layer == "behind_person" for x in active):
            keep = person_model(self.models)(frame)
            if self._mask and self._mask[0] == clip.id:  # làm mượt giữa hai khung để viền không rung
                keep = 0.7 * keep + 0.3 * self._mask[1]
            self._mask = (clip.id, keep)
        frame = self._transition(frame, t)
        for text in active:
            self._text(frame, text, t, keep if text.layer == "behind_person" else None)
        return frame

    def _transition(self, frame: np.ndarray, t: float) -> np.ndarray:
        half = self.timeline.transition_duration / 2
        cut = next((c for c in self.timeline.clips[1:] if c.transition != "cut" and abs(t - c.start) < half), None)
        if cut is None:
            return frame
        amount = 1 - abs(t - cut.start) / half
        if cut.transition == "flash":
            return cv2.addWeighted(frame, 1 - 0.85 * amount, np.full_like(frame, 255), 0.85 * amount, 0)
        if cut.transition == "fade_black":
            return (frame * (1 - amount)).astype(np.uint8)
        # Lia nhòe: hình trượt ngang nhanh dần rồi chậm dần quanh điểm cắt.
        h, w = frame.shape[:2]
        shift = 0.25 * w * amount ** 2 * (-1 if t < cut.start else 1)
        reach = max(1, round(0.22 * w * amount))
        small = cv2.resize(frame, (w // 2, h // 2), interpolation=cv2.INTER_AREA)
        small = cv2.warpAffine(small, np.float32([[1, 0, shift / 2], [0, 1, 0]]), (w // 2, h // 2), borderMode=cv2.BORDER_REFLECT)
        small = cv2.blur(cv2.blur(small, (max(1, reach // 2), 1)), (max(1, reach // 4), 1))
        return cv2.resize(small, (w, h), interpolation=cv2.INTER_LINEAR)

    def _text(self, frame, text: Text, t: float, keep) -> None:
        if text.id not in self._sprites:
            self._sprites[text.id] = self._layout.sprites(self.timeline, text, *self.size)
        style = self._styles[text.style]
        em = style.size.value * min(self.size[1], self.size[0] * 16 / 9) * text.scale
        enter, leave = style.animation_in.value, style.animation_out.value
        length = text.end - text.start
        into, out = min(enter.duration, 0.5, length / 2), min(leave.duration, 0.4, length / 3)
        ending = pose(leave, (text.end - t) / out) if out > 0 else (1, 1, 0, 0, 0)
        for sprite in self._sprites[text.id]:
            if t < sprite.start - 1e-4:
                continue
            opacity, scale, dx, dy, soft = pose(enter, (t - sprite.start + 1 / self.timeline.fps) / into) if into > 0 else (1, 1, 0, 0, 0)
            # Hiệu ứng ra chạy ngược, trượt tiếp về phía trước.
            opacity, scale, dx, dy, soft = opacity * ending[0], scale * ending[1], dx - ending[2], dy - ending[3], soft + ending[4]
            image = sprite.image
            if abs(scale - 1) > 0.005:
                image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
            if soft > 0.01:
                image = cv2.GaussianBlur(image, (0, 0), soft * em)
            paste(frame, image, text.x * self.size[0] + sprite.x * scale + dx * em, text.y * self.size[1] + sprite.y * scale + dy * em, opacity, keep)


# ---------- Xuất ----------

def encode(composer: Composer, target: Path, draft: bool, progress: Callable[[float], None]) -> None:
    """Ghép hình với giọng gốc thành MP4 H.264/AAC."""
    timeline = composer.timeline
    w, h = composer.size
    voice, _ = composer.sources[timeline.presenter]
    parts = "".join(
        f"[1:a:0]atrim={p.source_start:.4f}:{p.source_start + p.end - p.start:.4f},asetpts=PTS-STARTPTS,"
        f"afade=t=in:d=0.01,afade=t=out:st={max(0, p.end - p.start - 0.01):.4f}:d=0.01[a{i}];" for i, p in enumerate(timeline.speech))
    joined = "".join(f"[a{i}]" for i in range(len(timeline.speech)))
    graph = (f"[0:v]scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v];{parts}{joined}concat=n={len(timeline.speech)}:v=0:a=1,"
             f"aresample=48000,apad,atrim=0:{timeline.duration:.4f}[a]")
    quality = ["-preset", "ultrafast", "-crf", "24"] if draft else ["-preset", "medium", "-crf", "18"]
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", str(timeline.fps),
             "-i", "pipe:0", *SAFE_INPUT, "-i", str(voice), "-filter_complex", graph, "-map", "[v]", "-map", "[a]",
             "-c:v", "libx264", *quality, "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
             "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-movflags", "+faststart", "-f", "mp4", str(target)],
            stdin=subprocess.PIPE, stderr=errors)
        try:
            total = round(timeline.duration * timeline.fps)
            for n, frame in enumerate(composer.frames()):
                progress(n / total)
                process.stdin.write(frame.data)
            process.stdin.close()
            if process.wait() != 0:
                raise BrokenPipeError
        except BrokenPipeError:
            process.wait()
            errors.seek(0)
            raise MediaError("FFmpeg dừng khi đang xuất: " + errors.read()[-300:].decode("utf-8", "replace").strip())
        finally:
            process.kill()
            process.wait()
