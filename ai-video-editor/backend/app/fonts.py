"""Tìm font miễn phí gần nhất: dựng lại đúng dòng chữ bằng từng font rồi so hình dạng với chữ trong video."""
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


@dataclass(frozen=True)
class Font:
    id: str
    family: str
    category: str  # sans, serif, script, display
    file: str
    weights: tuple[int, ...]
    italic: bool = False
    variable: bool = True


_WEIGHTS = (400, 500, 600, 700, 800, 900)
FONTS = {f.id: f for f in [
    Font("inter", "Inter", "sans", "Inter[opsz,wght].ttf", _WEIGHTS),
    Font("inter-italic", "Inter", "sans", "Inter-Italic[opsz,wght].ttf", _WEIGHTS, True),
    Font("montserrat", "Montserrat", "sans", "Montserrat[wght].ttf", _WEIGHTS),
    Font("montserrat-italic", "Montserrat", "sans", "Montserrat-Italic[wght].ttf", _WEIGHTS, True),
    Font("roboto", "Roboto", "sans", "Roboto[wdth,wght].ttf", _WEIGHTS),
    Font("roboto-italic", "Roboto", "sans", "Roboto-Italic[wdth,wght].ttf", _WEIGHTS, True),
    Font("nunito", "Nunito", "sans", "Nunito[wght].ttf", _WEIGHTS),
    Font("be-vietnam-pro", "Be Vietnam Pro", "sans", "BeVietnamPro-Bold.ttf", (700,), variable=False),
    Font("oswald", "Oswald", "display", "Oswald[wght].ttf", (400, 500, 600, 700)),
    Font("anton", "Anton", "display", "Anton-Regular.ttf", (400,), variable=False),
    Font("barlow-condensed", "Barlow Condensed", "display", "BarlowCondensed-Bold.ttf", (700,), variable=False),
    Font("paytone-one", "Paytone One", "display", "PaytoneOne-Regular.ttf", (400,), variable=False),
    Font("bangers", "Bangers", "display", "Bangers-Regular.ttf", (400,), variable=False),
    Font("playfair", "Playfair Display", "serif", "PlayfairDisplay[wght].ttf", _WEIGHTS),
    Font("playfair-italic", "Playfair Display", "serif", "PlayfairDisplay-Italic[wght].ttf", _WEIGHTS, True),
    Font("source-serif", "Source Serif 4", "serif", "SourceSerif4[opsz,wght].ttf", _WEIGHTS),
    Font("source-serif-italic", "Source Serif 4", "serif", "SourceSerif4-Italic[opsz,wght].ttf", _WEIGHTS, True),
    Font("lobster", "Lobster", "script", "Lobster-Regular.ttf", (400,), variable=False),
    Font("dancing-script", "Dancing Script", "script", "DancingScript[wght].ttf", (400, 500, 600, 700)),
    Font("great-vibes", "Great Vibes", "script", "GreatVibes-Regular.ttf", (400,), variable=False),
]}

EM = 80


@dataclass
class Match:
    font_id: str
    weight: int
    score: float  # IoU sau khi căn khít, 0..1
    em_ratio: float  # cỡ font / chiều cao phần mực của dòng chữ
    tracking: float  # giãn chữ, theo em


class Matcher:
    def __init__(self, folder: Path):
        self.folder = folder
        self._load = lru_cache(maxsize=None)(self._load_font)

    def _load_font(self, font_id: str, weight: int):
        font = FONTS[font_id]
        loaded = ImageFont.truetype(str(self.folder / font.file), EM)
        if font.variable:
            axes = loaded.get_variation_axes()
            values = []
            for axis in axes:
                name = axis["name"].decode() if isinstance(axis["name"], bytes) else axis["name"]
                if name.lower().startswith("weight"):
                    values.append(weight)
                elif name.lower().startswith("optical"):
                    values.append(axis["maximum"])
                else:
                    values.append(axis["default"])
            loaded.set_variation_by_axes(values)
        return loaded

    def _render(self, text: str, font, tracking: float) -> np.ndarray | None:
        width = int(font.getlength(text) + max(0, tracking) * len(text)) + 4 * EM
        image = Image.new("L", (width, 3 * EM))
        draw = ImageDraw.Draw(image)
        if tracking:
            for i, letter in enumerate(text):
                x = font.getlength(text[:i + 1]) - font.getlength(letter) + i * tracking
                draw.text((2 * EM + x, EM), letter, font=font, fill=255)
        else:
            draw.text((2 * EM, EM), text, font=font, fill=255)
        return _tight(np.asarray(image) > 127)

    def match(self, mask: np.ndarray, text: str) -> list[Match]:
        """mask: phần mực của chữ (True), cắt khít."""
        target = _tight(mask)
        if target is None or len(text) < 2:
            return []
        h, w = target.shape
        results = []
        for font in FONTS.values():
            for weight in font.weights:
                loaded = self._load(font.id, weight)
                plain = self._render(text, loaded, 0)
                if plain is None:
                    continue
                wanted = w * plain.shape[0] / h
                tracking = float(np.clip((wanted - plain.shape[1]) / (len(text) - 1), -0.12 * EM, 0.25 * EM))
                drawn = self._render(text, loaded, tracking) if abs(tracking) > 0.5 else plain
                stretch = (w / h) / (drawn.shape[1] / drawn.shape[0])
                fitted = cv2.resize(drawn.astype(np.uint8) * 255, (w, h), interpolation=cv2.INTER_AREA) > 127
                iou = np.logical_and(fitted, target).sum() / max(1, np.logical_or(fitted, target).sum())
                penalty = max(0.0, abs(float(np.log(stretch))) - 0.03) + 0.5 * max(0.0, abs(tracking) / EM - 0.06)
                results.append(Match(font.id, weight, float(max(0, iou - penalty)), EM / drawn.shape[0], tracking / EM))
        return sorted(results, key=lambda m: -m.score)


def _tight(mask: np.ndarray) -> np.ndarray | None:
    rows, columns = np.flatnonzero(mask.any(1)), np.flatnonzero(mask.any(0))
    if len(rows) < 4 or len(columns) < 4:
        return None
    return mask[rows[0]:rows[-1] + 1, columns[0]:columns[-1] + 1]
