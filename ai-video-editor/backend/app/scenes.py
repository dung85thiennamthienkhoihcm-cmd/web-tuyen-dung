"""Chia clip căn nhà thành các cảnh và đoán loại cảnh bằng CLIP (ONNX, chạy trên CPU)."""
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from .content import SCENE_LABELS, Scene, SceneList
from .media import MediaError
from .video import frames, scaled

MODEL_LABELS = [label for label in SCENE_LABELS if label != "other"]
SURE = 0.45  # dưới mức này thì để "Khác" thay vì đoán bừa
SHORTEST = 1.0
FPS = 2.0
_MEAN = np.array([0.48145466, 0.4578275, 0.40821073], np.float32)
_STD = np.array([0.26862954, 0.26130258, 0.27577711], np.float32)


class Classifier:
    def __init__(self, folder: Path):
        import onnxruntime

        self._model = onnxruntime.InferenceSession(str(folder / "scene_vision.onnx"), providers=["CPUExecutionProvider"])
        self._labels = np.load(Path(__file__).with_name("scene_labels.npy"))

    def __call__(self, image: np.ndarray) -> np.ndarray:
        """Xác suất theo MODEL_LABELS."""
        rgb = cv2.cvtColor(cv2.resize(image, (224, 224), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
        x = ((rgb / np.float32(255) - _MEAN) / _STD).astype(np.float32).transpose(2, 0, 1)[None]
        vector = self._model.run(["image_embeds"], {"pixel_values": x})[0][0]
        scores = 100 * self._labels @ (vector / np.linalg.norm(vector))
        scores = np.exp(scores - scores.max())
        return scores / scores.sum()


def find_scenes(path: Path, meta: dict, models: Path, thumbs: Path, asset_id: str,
                progress: Callable[[str, float], None]) -> SceneList:
    classify = Classifier(models)
    fps = min(FPS, max(0.5, 600 / meta["duration"])) if meta["duration"] > 1 else 4.0
    chances, sharp, small = [], [], []
    for time, image in frames(path, scaled(meta, 480, 2), fps):
        progress("Nhận diện cảnh", min(0.95, 0.95 * time / meta["duration"]))
        chances.append(classify(image))
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        sharp.append(np.log1p(cv2.Laplacian(gray, cv2.CV_32F).var()))
        small.append(cv2.resize(gray, (18, 32), interpolation=cv2.INTER_AREA).astype(np.float32))
    if not chances:
        raise MediaError("Không đọc được khung hình nào từ clip này.")
    chances, sharp = np.array(chances), np.array(sharp)
    change = np.array([0, *[np.abs(a - b).mean() for a, b in zip(small, small[1:])]])

    spans = split_spans(chances, change, max(1, round(SHORTEST * fps)))
    scenes = []
    for number, (a, b) in enumerate(spans, start=1):
        mean = chances[a:b].mean(0)
        best = int(mean.argmax())
        guess = MODEL_LABELS[best] if mean[best] >= SURE else "other"
        start, end = a / fps, min(b / fps, meta["duration"])
        steady = float(np.exp(-change[a + 1:b].mean() / 25)) if b - a > 1 else 0.5
        crisp = float(np.clip(sharp[a:b].mean() / 7, 0, 1))
        scenes.append(Scene(id=f"s{number}", start=round(start, 3), end=round(end, 3), label=guess, guess=guess,
                            confidence=round(float(mean[best]), 2), quality=round(0.5 * steady + 0.5 * crisp, 2)))
        for _, image in frames(path, scaled(meta, 320, 2), 5, start + (end - start) / 2, 0.4):
            (thumbs / f"{asset_id}-s{number}.jpg").write_bytes(cv2.imencode(".jpg", image)[1].tobytes())
            break
    return SceneList(scenes=scenes)


def split_spans(chances: np.ndarray, change: np.ndarray, shortest: int) -> list[tuple[int, int]]:
    """Ngắt ở điểm cắt hoặc khi loại cảnh đổi; đoạn quá ngắn nhập vào bên giống nó hơn."""
    count = len(chances)
    smooth = np.array([chances[max(0, i - 1):i + 2].mean(0) for i in range(count)])
    kinds = smooth.argmax(1)
    cuts = {i for i in range(1, count) if change[i] > 45}
    starts = [0, *sorted(cuts | {i for i in range(1, count) if kinds[i] != kinds[i - 1]})]
    spans = list(zip(starts, [*starts[1:], count]))
    while len(spans) > 1:
        lengths = [b - a for a, b in spans]
        i = int(np.argmin(lengths))
        if lengths[i] >= shortest:
            break

        def likeness(j):
            if not 0 <= j < len(spans):
                return -1.0
            return float(chances[slice(*spans[i])].mean(0) @ chances[slice(*spans[j])].mean(0))
        j = i - 1 if likeness(i - 1) >= likeness(i + 1) else i + 1
        low, high = min(i, j), max(i, j)
        spans[low:high + 1] = [(spans[low][0], spans[high][1])]
    return spans
