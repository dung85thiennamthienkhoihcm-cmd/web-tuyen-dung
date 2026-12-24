"""Phân tích video mẫu thành Style DNA: cảnh, chữ, màu, font, chuyển động, nhịp dựng, âm lượng."""
import json
import math
import subprocess
from collections import Counter
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from typing import Callable, Iterator

import cv2
import numpy as np
from scenedetect import FrameTimecode
from scenedetect.detectors import ContentDetector

from .dna import Animation, Attr, Gradient, Range, Sample, Stroke, StyleDNA, TextStyle, Transition
from .fonts import FONTS, Matcher, Match
from .media import SAFE_INPUT, MediaError
from .ocr import Line, Reader, rectify

MARGIN = 0.5  # lề quanh dòng chữ khi cắt ra đo, theo chiều cao dòng
Progress = Callable[[str, float], None]


@dataclass
class Observation:
    time: float
    line: Line
    crop: np.ndarray


@dataclass
class Track:
    """Một dòng chữ theo dõi qua thời gian."""
    observations: list[Observation]
    text: str = ""
    best: list[Observation] = field(default_factory=list)
    entrance: tuple[Animation, float] | None = None
    exit: tuple[Animation, float] | None = None
    vietnamese: bool = False

    @property
    def start(self) -> float:
        return self.observations[0].time

    @property
    def end(self) -> float:
        return self.observations[-1].time



@dataclass
class Word:
    """Một từ trong dòng: đơn vị để đo kiểu chữ, vì một dòng thường trộn nhiều kiểu."""
    track: Track
    text: str
    start: float
    look: "Look"
    matches: dict[tuple[str, int], Match]

    @property
    def end(self) -> float:
        return self.track.end

    @property
    def top(self) -> Match:
        return max(self.matches.values(), key=lambda m: m.score)


@dataclass
class Look:
    mask: np.ndarray
    color: np.ndarray  # Lab
    gradient: tuple[str, np.ndarray, np.ndarray] | None
    stroke: tuple[np.ndarray, float] | None  # màu, bề dày theo chiều cao mực
    shadow: float
    ink_height: float  # px trong khung phân tích
    clean: float  # 0..1, độ tách bạch giữa chữ và nền


# ---------- Đọc khung hình ----------

def frames(path: Path, size: tuple[int, int], fps: float, start: float = 0, length: float | None = None
           ) -> Iterator[tuple[float, np.ndarray]]:
    w, h = size
    window = ["-t", f"{length:.3f}"] if length else []
    process = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-nostdin", *SAFE_INPUT, "-ss", f"{start:.3f}", *window, "-i", str(path),
         "-map", "0:V:0", "-vf", f"fps={fps:.5f},scale={w}:{h}", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        index = 0
        while len(data := process.stdout.read(w * h * 3)) == w * h * 3:
            yield start + index / fps, np.frombuffer(data, np.uint8).reshape(h, w, 3)
            index += 1
    finally:
        process.kill()
        process.stdout.close()
        process.wait()


def scaled(meta: dict, long_side: int, multiple: int) -> tuple[int, int]:
    scale = min(1, long_side / max(meta["width"], meta["height"]))
    return tuple(max(multiple, round(meta[k] * scale / multiple) * multiple) for k in ("width", "height"))


# ---------- Cảnh và chuyển cảnh ----------

def analyse_shots(path: Path, meta: dict, step: Callable[[float], None]):
    fps = float(min(meta["fps"] or 30, 30))
    detector = ContentDetector(threshold=27, min_scene_len=max(3, round(fps * 0.3)))
    cuts, sharp, light, thumbs = [], [], [], []
    for time, image in frames(path, scaled(meta, 320, 2), fps):
        index = len(sharp)
        cuts += [c.seconds for c in detector.process_frame(FrameTimecode(index, fps), image)]
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        sharp.append(sharpness(gray))
        light.append(gray.mean())
        if index % round(fps) == 0:
            thumbs.append(cv2.resize(image, (18, 32), interpolation=cv2.INTER_AREA))
            step(time / meta["duration"])
    if not sharp:
        raise MediaError("Không đọc được khung hình nào từ video mẫu.")
    cuts += [c.seconds for c in detector.post_process(FrameTimecode(len(sharp) - 1, fps))]
    sharp, light = np.array(sharp), np.array(light)
    cuts = sorted({round(float(c), 3) for c in cuts})

    kinds: dict[str, list[float]] = {}
    for cut in cuts:
        kind, frames_used = classify_cut(sharp, light, round(cut * fps), fps)
        kinds.setdefault(kind, []).append(frames_used / fps)
    transitions = [
        Transition(kind=k, count=len(d), share=round(len(d) / len(cuts), 3), duration=round(float(np.median(d)), 3))
        for k, d in sorted(kinds.items(), key=lambda kv: -len(kv[1]))
    ]
    return cuts, transitions, np.array(thumbs)


def sharpness(gray: np.ndarray) -> float:
    """Trung vị trên lưới ô, để chữ và viền chữ (luôn sắc) không che mất độ nhòe của cảnh."""
    detail = cv2.Laplacian(gray, cv2.CV_32F) ** 2
    return float(np.median(cv2.resize(detail, (9, 16), interpolation=cv2.INTER_AREA)))


def classify_cut(sharp: np.ndarray, light: np.ndarray, at: int, fps: float) -> tuple[str, int]:
    near, wide = max(2, round(fps * 0.15)), round(fps * 0.6)
    lo, hi = max(0, at - near), min(len(sharp), at + near + 1)
    before, after = slice(max(0, at - wide), lo), slice(hi, at + wide)
    around_light = np.concatenate([light[before], light[after]])
    if len(around_light) < 4:
        return "cut", 0
    if light[lo:hi].max() > max(around_light.max() + 35, 190):
        return "flash", int((light[lo:hi] > around_light.max() + 15).sum())
    if light[lo:hi].min() < 18 and around_light.max() > 45:
        return "fade_black", int((light[lo:hi] < 30).sum())
    # Lia nhòe: hai bên điểm cắt đều mờ hẳn so với chính cảnh đó lúc ổn định.
    blurred = 0
    for side, steady in ((sharp[lo:at], sharp[before]), (sharp[at:hi], sharp[after])):
        if len(side) and len(steady):
            blurred += int((side < 0.4 * np.percentile(steady, 80)).sum())
    return ("blur", blurred) if blurred >= 3 else ("cut", 0)


# ---------- Theo dõi chữ ----------

def squash(text: str) -> str:
    return "".join(c for c in text.lower() if c.isalnum())


def similar(a: str, b: str) -> float:
    a, b = squash(a), squash(b)
    if not a or not b:
        return 0
    if len(min(a, b, key=len)) >= 2 and (a in b or b in a):
        return 1
    return SequenceMatcher(None, a, b).ratio()


def same_line(old: Line, new: Line) -> bool:
    ratio = new.height / max(old.height, 1)
    if not 0.55 < ratio < 1.8 or similar(old.text, new.text) < 0.6:
        return False
    dx, dy = np.abs(new.center - old.center)
    return dy < 0.9 * old.height and dx < 0.6 * max(old.width, new.width) + old.height


def track_text(path: Path, meta: dict, reader: Reader, size: tuple[int, int], fps: float,
               step: Callable[[float], None]) -> list[Track]:
    active: list[Track] = []
    done: list[Track] = []
    for time, image in frames(path, size, fps):
        step(time / meta["duration"])
        for track in [t for t in active if time - t.end > 2.5 / fps]:
            active.remove(track)
            done.append(track)
        free = list(active)
        for line in reader.read(image):
            if line.score < 0.6 or len(squash(line.text)) < 2:
                continue
            seen = Observation(time, line, rectify(image, line.box, margin=MARGIN))
            options = [t for t in free if same_line(t.observations[-1].line, line)]
            if options:
                track = max(options, key=lambda t: similar(t.observations[-1].line.text, line.text))
                free.remove(track)
                track.observations.append(seen)
            else:
                active.append(Track([seen]))
    kept = []
    for track in done + active:
        scores = [o.line.score for o in track.observations]
        # Chữ thoáng qua một khung hoặc đọc chập chờn thường là họa tiết trong cảnh, không phải chữ.
        if len(scores) < 2 or max(scores) < 0.88 or np.median(scores) < 0.75:
            continue
        settle(track)
        if track.best[0].line.height >= 0.012 * size[1]:
            kept.append(track)
    return sorted(kept, key=lambda t: t.start)


def settle(track: Track) -> None:
    """Chọn nội dung đáng tin nhất và vài khung rõ nhất để đo."""
    votes: Counter[str] = Counter()
    for o in track.observations:
        votes[o.line.text] += o.line.score ** 4 * (1 + 0.15 * len(o.line.text))
    track.text = votes.most_common(1)[0][0]
    same = [o for o in track.observations if o.line.text == track.text]
    track.best = sorted(same, key=lambda o: -o.line.score)[:4]


# ---------- Đo màu, viền, bóng ----------

def lab(image: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(image.astype(np.float32) / 255, cv2.COLOR_BGR2LAB)


def to_hex(color: np.ndarray) -> str:
    bgr = cv2.cvtColor(np.float32([[color]]), cv2.COLOR_LAB2BGR)[0, 0]
    b, g, r = (int(round(float(c) * 255)) for c in np.clip(bgr, 0, 1))
    return f"#{r:02x}{g:02x}{b:02x}"


def distance(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.linalg.norm(np.asarray(a) - np.asarray(b)))


def ink_mask(pixels: np.ndarray, sides: tuple[float, float]) -> tuple[np.ndarray, float] | None:
    """Tách phần ruột chữ bằng cách gom màu, chọn nhóm vừa nằm giữa dòng vừa ít dính mép ảnh."""
    h, w = pixels.shape[:2]
    flat = pixels.reshape(-1, 3)
    pad = h * MARGIN / (1 + 2 * MARGIN)
    inner = np.zeros(h, bool)
    inner[round(pad * 0.7):h - round(pad * 0.7)] = True
    body = slice(round(sides[0]), w - round(sides[1]))
    found = []
    for k in (2, 3, 4, 5):
        _, labels, _ = cv2.kmeans(flat, k, None, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_MAX_ITER, 20, 0.5),
                                  2, cv2.KMEANS_PP_CENTERS)
        labels = labels.reshape(h, w)
        for j in range(k):
            mask = own_ink(labels == j, pad, sides)
            share = mask[inner].mean()
            if not 0.06 < share < 0.65:
                continue
            lost = 1 - mask[:, body].sum() / max(1, (labels == j)[:, body].sum())  # phần cùng màu nhưng tràn ra mép: dấu hiệu của nền
            columns = mask[inner][:, body].any(0).mean()  # chữ phải trải dọc cả từ
            ring = cv2.dilate(mask.astype(np.uint8), np.ones((5, 5))) > 0
            contrast = distance(np.median(pixels[mask], 0), np.median(pixels[ring & ~mask], 0)) if (ring & ~mask).any() else 0
            quality = columns - 0.7 * lost + min(contrast, 60) / 120
            if quality >= 0.6:
                found.append((quality, columns, mask))
    if not found:
        return None
    quality, columns, mask = max(found, key=lambda f: f[0])
    # Nhóm rõ nhất có thể là viền. Nếu bên trong nó còn một nhóm trải đủ bề ngang thì đó mới là ruột chữ
    # (lỗ rỗng của O, P, A cũng nằm bên trong nhưng không trải đủ).
    contours, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    filled = cv2.drawContours(np.zeros((h, w), np.uint8), contours, -1, 1, -1) > 0
    inside = [f for f in found if f[1] > 0.7 * columns and (f[2] & filled & ~mask).sum() > 0.85 * f[2].sum()]
    if inside:
        quality, _, mask = max(inside, key=lambda f: f[0])
    return mask, float(np.clip(quality / 1.3, 0, 1))


def own_ink(mask: np.ndarray, pad: float, sides: tuple[float, float]) -> np.ndarray:
    """Bỏ bụi, mảng dính mép ảnh và nét của dòng bên cạnh."""
    h, w = mask.shape
    _, labels, stats, centers = cv2.connectedComponentsWithStats(mask.astype(np.uint8))
    x, y, bw, bh, area = stats.T
    keep = ((area >= h * h * 0.0015) & (x > 0) & (y > 1) & (x + bw < w) & (y + bh < h - 1)
            & (centers[:, 1] > pad * 0.9) & (centers[:, 1] < h - pad * 0.9)
            & (centers[:, 0] > sides[0] * 0.9) & (centers[:, 0] < w - sides[1] * 0.9))
    keep[0] = False
    return keep[labels]


def measure_look(source: np.ndarray, sides: tuple[float, float]) -> Look | None:
    """source: ảnh cắt một từ, có lề MARGIN phía trên và dưới; sides: lề trái, phải (px)."""
    height = 128
    scale = height / source.shape[0]
    crop = cv2.resize(source, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    pixels = lab(crop)
    found = ink_mask(pixels, (sides[0] * scale, sides[1] * scale))
    if found is None:
        return None
    mask, clean = found
    solid = cv2.erode(mask.astype(np.uint8), np.ones((3, 3))) > 0
    if solid.sum() < 30:
        solid = mask
    color = np.median(pixels[solid], 0)
    rows, columns = np.flatnonzero(mask.any(1)), np.flatnonzero(mask.any(0))
    ink = rows[-1] - rows[0] + 1

    gradient = None
    for direction, (lo, hi), axis in (("vertical", (rows[0], rows[-1]), 0), ("horizontal", (columns[0], columns[-1]), 1)):
        where = np.indices(mask.shape)[axis]
        quarter = (hi - lo) / 4
        first, last = solid & (where <= lo + quarter), solid & (where >= hi - quarter)
        if first.sum() > 15 and last.sum() > 15:
            ends = np.median(pixels[first], 0), np.median(pixels[last], 0)
            if distance(*ends) > max(18, distance(*gradient[1:]) if gradient else 0):
                gradient = (direction, *ends)

    # Đi dần ra ngoài mép chữ: viền là một dải cùng màu, khác cả ruột chữ lẫn nền phía xa.
    outside = cv2.distanceTransform((~mask).astype(np.uint8), cv2.DIST_L2, 5)
    far = (outside > 0.3 * ink) & (outside < 0.5 * ink)
    backdrop = np.median(pixels[far], 0) if far.sum() > 50 else None
    stroke, shadow = None, 0.0
    first = (outside > 1.5) & (outside <= 3.5)
    if backdrop is not None and first.sum() > 50:
        near = np.median(pixels[first], 0)
        spread = np.linalg.norm(pixels[first] - near, axis=1)
        if distance(near, color) > 25 and distance(near, backdrop) > 25 and np.median(spread) < 12:
            width = 3.5
            while width < 0.25 * ink:
                band = (outside > width) & (outside <= width + 1)
                if band.sum() < 20 or distance(np.median(pixels[band], 0), near) > 0.5 * distance(near, backdrop):
                    break
                width += 1
            stroke = (near, float(width / ink))
        else:
            halo = (outside > 0.04 * ink) & (outside < 0.14 * ink)
            drop = float(np.median(pixels[far][:, 0]) - np.median(pixels[halo][:, 0])) if halo.any() else 0
            shadow = float(np.clip(drop / max(20, np.median(pixels[far][:, 0])), 0, 1))
    return Look(mask, color, gradient, stroke, shadow, ink / scale, clean)


def restore_spaces(text: str, mask: np.ndarray) -> str:
    """OCR hay bỏ mất khoảng trắng khi chữ khít: tìm lại bằng khe hở thật giữa các nét."""
    if " " in text or len(text) < 4:
        return text
    columns = np.flatnonzero(mask.any(0))
    rows = np.flatnonzero(mask.any(1))
    ink, left, span = rows[-1] - rows[0] + 1, columns[0], columns[-1] - columns[0] + 1
    steps = np.diff(columns)
    gaps = steps[steps > 1]
    usual = np.median(gaps) if len(gaps) else 0
    cuts = []
    for at in np.flatnonzero(steps > max(0.13 * ink, 1.8 * usual)):
        cuts.append((columns[at] + steps[at] / 2 - left) / span)
    # Bề rộng tương đối của từng chữ để biết khe nằm sau chữ thứ mấy.
    sizes = np.array([0.45 if c in "iIlíìỉĩị1.,'!:tfjr" else 1.45 if c in "mwMW" else 1.0 for c in text])
    ends = np.cumsum(sizes) / sizes.sum()
    for index in sorted({int(np.argmin(np.abs(ends[:-1] - c))) + 1 for c in cuts}, reverse=True):
        text = text[:index] + " " + text[index:]
    return text


def measure_words(track: Track, matcher: Matcher, reader: Reader) -> list[Word]:
    words, spelled = [], []
    for position, (text, _, _) in enumerate(track.best[0].line.words):
        spelled.append(text)
        if len(squash(text)) < 2:
            continue
        crops, looks = [], []
        for o in track.best:
            if len(o.line.words) != len(track.best[0].line.words):
                continue
            _, left, right = o.line.words[position]
            h, w = o.crop.shape[:2]
            pad = h * MARGIN / (1 + 2 * MARGIN)
            span = w - 2 * pad
            # Ranh giới từ do OCR báo có thể lẹm vào chữ: cắt rộng ra, rồi chỉ giữ nét có tâm nằm trong từ.
            begin, end = pad + left * span, pad + right * span
            x0 = max(0, round(begin - (pad if left == 0 else pad / 2)))
            x1 = min(w, round(end + (pad if right == 1 else pad / 2)))
            crops.append(o.crop[round(pad):h - round(pad), round(pad + left * span):round(pad + right * span)])
            if x1 - x0 >= 8 and (look := measure_look(o.crop[:, x0:x1], (begin - x0, x1 - end))):
                looks.append(look)
        if track.vietnamese and crops[0].size:
            text = reader.read_vietnamese(crops[0], text)
        if looks:
            text = restore_spaces(text, max(looks, key=lambda l: l.clean).mask)
        spelled[-1] = text
        if not looks:
            continue
        tried = [(l, matcher.match(l.mask, text)) for l in sorted(looks, key=lambda l: -l.clean)[:3]]
        tried = [(l, m) for l, m in tried if m]
        if not tried:
            continue
        look, matches = max(tried, key=lambda pair: pair[1][0].score)
        if matches[0].score < 0.35:
            continue
        alike = [l for l in looks if distance(l.color, look.color) < 30]
        look.color = np.median([l.color for l in alike], 0)
        look.ink_height = float(np.median([l.ink_height for l in alike]))
        start = next((o.time for o in track.observations if squash(text)[:3] in squash(o.line.text)), track.start)
        words.append(Word(track, text, start, look, {(m.font_id, m.weight): m for m in matches}))
    track.text = " ".join(spelled) or track.text
    return words


# ---------- Hiệu ứng vào/ra ----------

def edge_motion(path: Path, reader: Reader, size: tuple[int, int], track: Track, fps: float, entering: bool
                ) -> tuple[Animation, float]:
    """Xem lại đoạn đầu (hoặc cuối) của dòng chữ ở đủ FPS, chỉ trong vùng quanh chữ."""
    moment = track.start if entering else track.end
    first = max(0, moment - (0.2 if entering else 0.4))
    line = track.observations[0 if entering else -1].line
    top = int(np.clip(line.center[1] - 2 * line.height - 64, 0, size[1] - 32)) // 32 * 32
    bottom = min(size[1], max(top + 160, int(math.ceil((line.center[1] + 2 * line.height + 64) / 32)) * 32))
    states = []
    for time, image in frames(path, size, fps, first, 0.6):
        region = np.ascontiguousarray(image[top:bottom])
        for found in reader.read(region):
            if similar(found.text, line.text) >= 0.6 and abs(found.center[1] + top - line.center[1]) < 1.6 * line.height:
                crop = cv2.cvtColor(rectify(region, found.box, 48), cv2.COLOR_BGR2GRAY).astype(np.float32)
                states.append((time, found.height, *found.center, np.percentile(crop, 97) - np.percentile(crop, 3),
                               np.abs(cv2.Laplacian(crop, cv2.CV_32F)).mean(), found.width, len(squash(found.text))))
                break
    if len(states) < 6:
        return Animation(kind="none", duration=0), 0.2
    s = np.array(states if entering else states[::-1])
    letters = s[:, 7]
    settled = np.median(s[len(s) // 2:], 0)
    whole = letters[0] >= 0.9 * settled[7]  # chữ hiện dần từng từ thì bề ngang và tâm x không nói lên chuyển động
    h = settled[1]
    changes = {
        "scale": (s[0, 1] - h) / h,
        "y": (s[0, 3] - settled[3]) / h,
        "x": (s[0, 2] - settled[2]) / h if whole else 0.0,
        "contrast": (s[0, 4] - settled[4]) / max(settled[4], 1),
        "blur": (s[0, 5] - settled[5]) / max(settled[5], 1),
    }
    series = {"scale": s[:, 1] / h, "y": s[:, 3] / h, "x": s[:, 2] / h, "contrast": s[:, 4] / max(settled[4], 1),
              "blur": s[:, 5] / max(settled[5], 1)}
    limits = {"scale": 0.15, "y": 0.35, "x": 0.5, "contrast": 0.3, "blur": 0.4}
    name = max(changes, key=lambda k: abs(changes[k]) / limits[k])
    amount = changes[name]
    if abs(amount) < limits[name] or (name in ("contrast", "blur") and amount > 0):
        return Animation(kind="none", duration=0), 0.6
    values, final = series[name], series[name][len(s) // 2:].mean()
    moving = np.abs(values - final) > 0.15 * abs(values[0] - final)
    count = int(np.argmin(moving)) if not moving.all() else len(s) // 2
    if count < 2:
        return Animation(kind="none", duration=0), 0.5
    into = 1 if entering else -1
    kind = {
        "scale": "scale_up" if amount * into < 0 else "scale_down",
        "y": "slide_up" if amount * into > 0 else "slide_down",
        "x": "slide_left" if amount * into > 0 else "slide_right",
        "contrast": "fade", "blur": "blur",
    }[name]
    halfway = abs(values[count // 2] - values[0]) / max(abs(final - values[0]), 1e-6)
    easing = "ease_out" if halfway > 0.6 else "ease_in" if halfway < 0.4 else "linear"
    if not entering:
        easing = {"ease_out": "ease_in", "ease_in": "ease_out"}.get(easing, easing)
    strength = min(1.0, abs(amount) / limits[name] / 3)
    return Animation(kind=kind, duration=round(count / fps, 3), easing=easing), round(0.35 + 0.35 * strength, 2)


# ---------- Gom nhóm thành kiểu chữ ----------

def group_words(words: list[Word], frame_height: int) -> list[list[Word]]:
    def weight(t):
        return t.top.score * t.look.clean * len(t.text) ** 0.5

    def em(t):
        return t.look.ink_height * t.top.em_ratio / frame_height

    def slot(t):
        font = FONTS[t.top.font_id]
        return ("sans" if font.category == "display" else font.category), font.italic

    def colorful(t):
        return float(np.hypot(*t.look.color[1:])) > 25

    groups: list[list[Word]] = []
    for track in sorted(words, key=weight, reverse=True):
        for group in groups:
            lead = group[0]
            if (slot(lead) == slot(track) and colorful(lead) == colorful(track)
                    and distance(lead.look.color, track.look.color) < 35
                    and 0.6 < em(track) / em(lead) < 1.65):
                group.append(track)
                break
        else:
            groups.append([track])
    return groups


def spread(values, low=10, high=90) -> Range:
    return Range(low=round(float(np.percentile(values, low)), 3), high=round(float(np.percentile(values, high)), 3))


def agreement(flags) -> float:
    flags = list(flags)
    return sum(flags) / len(flags)


def letter_case(text: str) -> str:
    letters = [c for c in text if c.isalpha()]
    if all(c.isupper() for c in letters):
        return "upper"
    if all(c.islower() for c in letters):
        return "lower"
    words = [w for w in text.split() if w[0].isalpha()]
    return "title" if len(words) > 1 and all(w[0].isupper() for w in words) else "mixed"


def revealed_by_word(track: Track) -> bool:
    texts = [squash(o.line.text) for o in track.observations]
    first, final = texts[0], squash(track.text)
    return len(first) <= 0.75 * len(final) and SequenceMatcher(None, first, final[:len(first)]).ratio() > 0.7


def describe(index: int, group: list[Word], tracks: list[Track], size: tuple[int, int]) -> TextStyle:
    width, height = size
    lines = list({id(w.track): w.track for w in group}.values())
    amount = np.array([len(t.text) * t.look.clean for t in group])
    totals: dict[tuple[str, int], float] = {}
    for track, w in zip(group, amount):
        for key, match in track.matches.items():
            totals[key] = totals.get(key, 0) + match.score * w
    font_id, weight = max(totals, key=totals.get)
    chosen = [t.matches[font_id, weight] for t in group]
    fit = totals[font_id, weight] / amount.sum()
    font_sure = round(float(np.clip((fit - 0.35) / 0.5, 0.05, 0.95)), 2)
    ems = np.array([t.look.ink_height * m.em_ratio for t, m in zip(group, chosen)])
    em = float(np.median(ems))
    clean = float(np.average([t.look.clean for t in group], weights=amount))
    n = len(group)
    many = min(1.0, 0.5 + 0.1 * n)

    color = np.median([t.look.color for t in group], 0)
    gradients = [t for t in group if t.look.gradient]
    gradient = None
    if len(gradients) > n / 2:
        way = Counter(t.look.gradient[0] for t in gradients).most_common(1)[0][0]
        ends = [t.look.gradient[1:] for t in gradients if t.look.gradient[0] == way]
        gradient = Gradient(direction=way, start=to_hex(np.median([e[0] for e in ends], 0)), end=to_hex(np.median([e[1] for e in ends], 0)))
    strokes = [(t.look.stroke, m) for t, m in zip(group, chosen) if t.look.stroke]
    stroke = None
    if len(strokes) > n / 2:
        stroke = Stroke(color=to_hex(np.median([s[0] for s, _ in strokes], 0)),
                        width=round(min(0.5, float(np.median([s[1] / m.em_ratio for s, m in strokes]))), 3))

    centers = np.array([np.median([o.line.center for o in t.best], 0) for t in lines]) / (width, height)
    x, y = np.median(centers, 0)
    stable = float(np.clip(1 - 4 * np.std(centers, 0).mean(), 0.1, 1))
    growing = [t for t in lines if revealed_by_word(t)]
    align, align_sure = ("center", 0.7) if abs(x - 0.5) < 0.06 else ("left", 0.4) if x < 0.5 else ("right", 0.4)
    if growing:
        def drift(t, corner):
            ends = t.observations[0].line.box[corner][0], t.best[0].line.box[corner][0]
            return abs(ends[0] - ends[1]) / t.best[0].line.height
        left, right = (float(np.median([drift(t, c) for t in growing])) for c in (0, 1))
        if left < 0.5 < right:
            align, align_sure = "left", 0.75

    gaps = []
    for a in lines:
        for b in tracks:
            overlap = min(a.end, b.end) - max(a.start, b.start)
            if a is not b and overlap >= 0:
                dx, dy = b.best[0].line.center - a.best[0].line.center
                if 0.4 * em < dy < 1.9 * em and abs(dx) < width * 0.35:
                    gaps.append(dy / em)
    cases = Counter(letter_case(t.text) for t in group).most_common(1)[0]
    angles = [math.degrees(math.atan2(*(t.best[0].line.box[1] - t.best[0].line.box[0])[::-1])) for t in lines]
    angle = float(np.median(angles))

    def motion(name):
        known = [getattr(t, name) for t in lines if getattr(t, name)]
        if not known:
            return Attr(value=Animation(kind="none", duration=0), confidence=0.1, source="estimated")
        kind, count = Counter(a.kind for a, _ in known).most_common(1)[0]
        same = [(a, c) for a, c in known if a.kind == kind]
        easing = Counter(a.easing for a, _ in same).most_common(1)[0][0]
        value = Animation(kind=kind, duration=round(float(np.median([a.duration for a, _ in same])), 3), easing=easing)
        trust = float(np.mean([c for _, c in same])) * (0.4 + 0.6 * count / len(known))
        return Attr(value=value, confidence=round(trust, 2), source="estimated")

    category = {"sans": "Chữ không chân", "serif": "Chữ có chân", "script": "Chữ viết tay", "display": "Chữ tiêu đề"}[FONTS[font_id].category]
    name = f"{category}{' nghiêng' if FONTS[font_id].italic else ''} {to_hex(color)}, cỡ {em / height * 100:.1f}%".replace(".", ",")
    measured = round(0.95 * clean * many, 2)
    clearest = sorted({id(w.track): w for w in sorted(group, key=lambda w: w.look.clean * w.top.score)}.values(),
                      key=lambda w: -w.look.clean * w.top.score * min(1, len(w.text) / 5))[:6]
    return TextStyle(
        id=f"kieu-{index + 1}", name=name,
        font=Attr(value=font_id, confidence=font_sure, source="estimated"),
        weight=Attr(value=weight, confidence=round(font_sure * 0.9, 2), source="estimated"),
        size=Attr(value=round(em / height, 4), confidence=round(clean * float(np.clip(1.1 - ems.std() / em, 0.2, 1)), 2)),
        tracking=Attr(value=round(float(np.median([m.tracking for m in chosen])), 3), confidence=round(font_sure * 0.8, 2), source="estimated"),
        line_height=Attr(value=round(float(np.median(gaps)), 2) if gaps else 1.1, confidence=round(min(0.8, 0.3 + 0.1 * len(gaps)), 2) if gaps else 0.1,
                         source="measured" if gaps else "estimated"),
        letter_case=Attr(value=cases[0], confidence=round(cases[1] / n * many, 2)),
        color=Attr(value=to_hex(color), confidence=measured),
        gradient=Attr(value=gradient, confidence=round(0.6 * clean * max(agreement(bool(t.look.gradient) for t in group), 1 - len(gradients) / n), 2), source="estimated"),
        stroke=Attr(value=stroke, confidence=round(0.75 * clean * max(len(strokes) / n, 1 - len(strokes) / n), 2), source="estimated"),
        shadow=Attr(value=round(float(np.median([t.look.shadow for t in group])), 2), confidence=0.35, source="estimated"),
        x=Attr(value=round(float(np.clip(x, 0, 1)), 3), confidence=round(stable, 2)),
        y=Attr(value=round(float(np.clip(y, 0, 1)), 3), confidence=round(stable, 2)),
        align=Attr(value=align, confidence=align_sure, source="estimated"),
        rotation=Attr(value=round(angle, 1) if abs(angle) >= 2 else 0, confidence=round(float(np.clip(0.9 - np.std(angles) / 20, 0.1, 0.9)), 2)),
        layer=Attr(value="front", confidence=0.1, source="estimated"),
        reveal=Attr(value="word" if len(growing) >= max(1, 0.3 * sum(" " in t.text for t in lines)) and growing else "line",
                    confidence=round(0.4 + 0.4 * min(1, len(growing) / 3), 2) if growing else 0.5),
        animation_in=motion("entrance"), animation_out=motion("exit"),
        duration=Attr(value=spread([t.end - t.start for t in lines]), confidence=round(0.9 * many, 2)),
        words=Attr(value=spread([len(t.text.split()) for t in lines]), confidence=round(0.8 * many, 2)),
        screen_time=round(sum(t.end - t.start for t in lines), 2),
        samples=[to_sample(w.track, size, w.text) for w in clearest],
    )


def to_sample(track: Track, size: tuple[int, int], word: str = "") -> Sample:
    box = track.best[0].line.box / size
    (x0, y0), (x1, y1) = np.clip(box.min(0), 0, 1), np.clip(box.max(0), 0, 1)
    return Sample(text=track.text, word=word, start=round(track.start, 2), end=round(track.end, 2),
                  box=tuple(round(float(v), 4) for v in (x0, y0, x1 - x0, y1 - y0)))


# ---------- Âm thanh, màu nền ----------

def loudness(path: Path) -> tuple[float | None, float | None]:
    result = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", *SAFE_INPUT, "-i", str(path), "-map", "0:a:0", "-af", "loudnorm=print_format=json",
         "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="replace")
    try:
        data = json.loads(result.stderr[result.stderr.rindex("{"):result.stderr.rindex("}") + 1])
        level, extent = float(data["input_i"]), float(data["input_lra"])
        return (round(level, 1), round(extent, 1)) if math.isfinite(level) else (None, None)
    except (ValueError, KeyError):
        return None, None


def dominant(thumbs: np.ndarray, k: int = 4) -> list[str]:
    pixels = np.concatenate([lab(t).reshape(-1, 3) for t in thumbs])
    k = min(k, len(np.unique(pixels.round(1), axis=0)))
    _, labels, centers = cv2.kmeans(pixels, k, None, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_MAX_ITER, 30, 0.5), 3, cv2.KMEANS_PP_CENTERS)
    return [to_hex(centers[i]) for i in np.argsort(-np.bincount(labels.ravel(), minlength=k))]


# ---------- Toàn bộ quy trình ----------

def analyse(path: Path, meta: dict, resources: Path, evidence: Path, progress: Progress) -> StyleDNA:
    """progress(bước, phần trăm) được gọi thường xuyên và có thể ném lỗi để dừng."""
    cv2.setRNGSeed(1)
    size = scaled(meta, 1280, 32)
    duration = meta["duration"]
    cuts, transitions, thumbs = analyse_shots(path, meta, lambda f: progress("Tìm cảnh", 0.1 * f))
    reader, matcher = Reader(resources), Matcher(resources)
    fps = min(8.0, max(2.0, 600 / duration))
    tracks = track_text(path, meta, reader, size, fps, lambda f: progress("Đọc chữ", 0.1 + 0.55 * f))

    # Có chữ mang dấu nghĩa là video tiếng Việt: đọc lại bằng mô hình đủ dấu.
    if tracks and agreement(any(c.isalpha() and not c.isascii() for c in t.text) for t in tracks) > 0.15:
        for track in tracks:
            track.vietnamese = True

    words = []
    for i, track in enumerate(tracks):
        progress("Đo màu và so font", 0.65 + 0.15 * i / len(tracks))
        words += measure_words(track, matcher, reader)
    measured = list({id(w.track): w.track for w in words}.values())

    motion_fps = float(min(meta["fps"] or 30, 30))
    watched = sorted(measured, key=lambda t: t.start - t.end)[:24]
    for i, track in enumerate(watched):
        progress("Đo chuyển động của chữ", 0.8 + 0.17 * i / len(watched))
        track.entrance = edge_motion(path, reader, size, track, motion_fps, True)
        track.exit = edge_motion(path, reader, size, track, motion_fps, False)

    progress("Tổng hợp", 0.97)
    groups = group_words(words, size[1])
    groups.sort(key=lambda g: -sum(len(w.text) * (w.end - w.start) for w in g))
    styles = [describe(i, g, measured, size) for i, g in enumerate(groups[:12])]
    save_evidence(path, meta, styles, evidence)

    edges = [0.0, *[c for c in cuts if 0 < c < duration], duration]
    shots = np.diff(edges)
    boxes = np.array([[s.box[0], s.box[1], 1 - s.box[0] - s.box[2], 1 - s.box[1] - s.box[3]]
                      for s in (to_sample(t, size) for t in measured)])
    covered = np.zeros(max(1, math.ceil(duration * 10)), bool)
    for track in measured:
        covered[int(track.start * 10):int(track.end * 10) + 1] = True
    level, extent = loudness(path) if meta["has_audio"] else (None, None)
    notes = ["Nhạc nền và hiệu ứng âm thanh chưa được tách riêng: mới đo âm lượng tổng.",
             "Chưa tự nhận ra chữ nằm sau lưng người: hãy chọn lớp chữ bằng tay."]
    if not styles:
        notes.insert(0, "Không tìm thấy chữ nào đủ rõ để đo trong video này.")
    unread = [t.text for t in tracks if not any(t is m for m in measured)]
    if unread:
        notes.append("Đọc được nhưng không đo được kiểu chữ (phối cảnh nghiêng, bị che hoặc nền quá rối): " + ", ".join(dict.fromkeys(unread[:12])))
    if len(groups) > 12:
        notes.append(f"Có {len(groups)} kiểu chữ, chỉ giữ 12 kiểu xuất hiện lâu nhất.")
    return StyleDNA(
        duration=duration, aspect_ratio=round(meta["width"] / meta["height"], 4), text_styles=styles,
        text_colors=Attr(value=list(dict.fromkeys(s.color.value for s in styles))[:6], confidence=0.7 if styles else 0),
        background_colors=Attr(value=dominant(thumbs), confidence=0.8),
        safe_area=Attr(value=tuple(round(float(np.clip(v, 0, 1)), 3) for v in np.percentile(boxes, 5, axis=0)) if len(boxes) else (0.05,) * 4,
                       confidence=0.7 if len(boxes) > 5 else 0.3),
        cuts=cuts, shot_length=Attr(value=spread(shots), confidence=0.75),
        average_shot=Attr(value=round(float(shots.mean()), 2), confidence=0.75),
        transitions=Attr(value=transitions, confidence=0.55 if transitions else 0.4, source="estimated"),
        text_coverage=Attr(value=round(float(covered.mean()), 3), confidence=0.8),
        loudness=Attr(value=level, confidence=0.95 if level is not None else 0),
        loudness_range=Attr(value=extent, confidence=0.9 if extent is not None else 0),
        notes=notes,
    )


def save_evidence(path: Path, meta: dict, styles: list[TextStyle], folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    size = scaled(meta, 960, 2)
    for style in styles:
        for i, sample in enumerate(style.samples[:3]):
            middle = sample.start + 0.6 * (sample.end - sample.start)
            for _, image in frames(path, size, meta["fps"] or 30, middle, 0.2):
                name = f"{style.id}-{i + 1}.jpg"
                (folder / name).write_bytes(cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 82])[1].tobytes())
                sample.frame = name
                break
