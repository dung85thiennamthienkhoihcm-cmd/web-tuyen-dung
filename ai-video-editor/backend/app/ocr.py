"""Tìm và đọc chữ trong khung hình bằng PP-OCRv6 (ONNX, chạy trên CPU)."""
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np
import onnxruntime

_MEAN = np.array([0.485, 0.456, 0.406], np.float32)
_STD = np.array([0.229, 0.224, 0.225], np.float32)
DETECT_SCALE = 0.75
_BASE_CHARACTERS = 18708  # từ điển tiếng Việt giữ nguyên phần đầu của từ điển gốc


@dataclass
class Line:
    text: str
    score: float
    box: np.ndarray  # 4 góc: trên-trái, trên-phải, dưới-phải, dưới-trái
    words: list[tuple[str, float, float]] = field(default_factory=list)  # từ, mép trái, mép phải (0..1 theo bề ngang)

    @property
    def width(self) -> float:
        return float(np.linalg.norm(self.box[1] - self.box[0]))

    @property
    def height(self) -> float:
        return float(np.linalg.norm(self.box[3] - self.box[0]))

    @property
    def center(self) -> np.ndarray:
        return self.box.mean(0)


def _order(points: np.ndarray) -> np.ndarray:
    points = points[np.argsort(points[:, 0])]
    left, right = (side[np.argsort(side[:, 1])] for side in (points[:2], points[2:]))
    return np.array([left[0], right[0], right[1], left[1]], np.float32)


def rectify(image: np.ndarray, box: np.ndarray, height: int | None = None, margin: float = 0) -> np.ndarray:
    """Cắt dòng chữ thành ảnh nằm ngang; margin tính theo chiều cao dòng."""
    w, h = np.linalg.norm(box[1] - box[0]), np.linalg.norm(box[3] - box[0])
    right, down = (box[1] - box[0]) / max(w, 1), (box[3] - box[0]) / max(h, 1)
    pad = margin * h
    corners = box + pad * np.array([-right - down, right - down, right + down, down - right], np.float32)
    w, h = w + 2 * pad, h + 2 * pad
    scale = height / h if height else 1
    out_w, out_h = max(8, round(w * scale)), max(8, round(h * scale))
    target = np.array([[0, 0], [out_w, 0], [out_w, out_h], [0, out_h]], np.float32)
    matrix = cv2.getPerspectiveTransform(corners.astype(np.float32), target)
    return cv2.warpPerspective(image, matrix, (out_w, out_h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


class Reader:
    def __init__(self, folder: Path):
        def session(name):
            return onnxruntime.InferenceSession(str(folder / name), providers=["CPUExecutionProvider"])
        self._det, self._rec, self._rec_vi = map(session, ("ocr_det.onnx", "ocr_rec.onnx", "ocr_rec_vi.onnx"))
        characters = (folder / "ocr_dict_vi.txt").read_text(encoding="utf-8").rstrip("\n").split("\n")
        self._base = ["", *characters[:_BASE_CHARACTERS], " "]
        self._vietnamese = ["", *characters, " "]

    def boxes(self, image: np.ndarray) -> list[np.ndarray]:
        """Dò ở cỡ 3/4 cho nhanh; tọa độ trả về theo ảnh gốc."""
        full_h, full_w = image.shape[:2]
        w, h = (max(32, round(v * DETECT_SCALE / 32) * 32) for v in (full_w, full_h))
        image = cv2.resize(image, (w, h), interpolation=cv2.INTER_AREA)
        back = np.array([full_w / w, full_h / h], np.float32)
        x = ((image / np.float32(255) - _MEAN) / _STD).astype(np.float32).transpose(2, 0, 1)[None]
        heat = self._det.run(None, {self._det.get_inputs()[0].name: x})[0][0, 0]
        contours, _ = cv2.findContours((heat > 0.2).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        found = []
        for contour in contours:
            (cx, cy), (w, h), angle = cv2.minAreaRect(contour)
            if min(w, h) < 3:
                continue
            x0, y0, bw, bh = cv2.boundingRect(contour)
            inside = np.zeros((bh, bw), np.uint8)
            cv2.drawContours(inside, [contour - (x0, y0)], -1, 1, -1)
            if heat[y0:y0 + bh, x0:x0 + bw][inside > 0].mean() < 0.45:
                continue
            grow = w * h * 1.4 / (w + h)
            found.append(_order(cv2.boxPoints(((cx, cy), (w + grow, h + grow), angle)) * back))
        return found

    @staticmethod
    def _decode(session, characters, crop) -> tuple[str, float, list[tuple[str, float, float]]]:
        width = max(16, round(48 * crop.shape[1] / crop.shape[0]))
        x = (cv2.resize(crop, (width, 48)) / 127.5 - 1).astype(np.float32).transpose(2, 0, 1)[None]
        out = session.run(None, {session.get_inputs()[0].name: x})[0][0]
        best = out.argmax(1)
        kept = [i for i, c in enumerate(best) if c and (i == 0 or c != best[i - 1])]
        if not kept:
            return "", 0.0, []
        score = float(np.mean([out[i, best[i]] for i in kept]))
        # Vị trí từng ký tự trong đầu ra cho biết khoảng trắng nằm ở đâu, tức ranh giới các từ.
        words, letters, left = [], "", 0.0
        for i in kept:
            if characters[best[i]] == " ":
                gap = (i + 0.5) / len(best)
                if letters:
                    words.append((letters, left, gap))
                letters, left = "", gap
            else:
                letters += characters[best[i]]
        if letters:
            words.append((letters, left, 1.0))
        return " ".join(w[0] for w in words), score, words

    def read(self, image: np.ndarray) -> list[Line]:
        lines = []
        for box in self.boxes(image):
            if np.linalg.norm(box[1] - box[0]) < 0.5 * np.linalg.norm(box[3] - box[0]):
                continue  # chữ dọc
            text, score, words = self._decode(self._rec, self._base, rectify(image, box, 48))
            if text:
                lines.append(Line(text, score, box, words))
        return lines

    def read_vietnamese(self, crop: np.ndarray, base_text: str) -> str:
        """Mô hình tiếng Việt đọc đúng dấu nhưng hay mất khoảng trắng và lẫn hoa/thường: lấy hai thứ đó từ bản gốc."""
        text = self._decode(self._rec_vi, self._vietnamese, crop)[0].replace(" ", "")
        if len(text) != len(base_text.replace(" ", "")):
            return text or base_text
        letters = iter(text)
        merged = []
        for original in base_text:
            if original == " ":
                merged.append(" ")
                continue
            letter = next(letters)
            merged.append(letter.lower() if original.islower() else letter.upper() if original.isupper() else letter)
        return "".join(merged)
