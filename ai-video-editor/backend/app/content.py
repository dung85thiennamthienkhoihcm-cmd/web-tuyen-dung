"""Kiểu dữ liệu cho lời dẫn và cảnh, dùng chung giữa phân tích, ghép cảnh và API."""
from typing import Literal

from pydantic import BaseModel

SCENE_LABELS = {
    "facade": "Mặt tiền", "living": "Phòng khách", "kitchen": "Bếp", "bedroom": "Phòng ngủ", "bathroom": "Phòng tắm",
    "stairs": "Cầu thang", "balcony": "Ban công", "rooftop": "Sân thượng", "yard": "Sân vườn", "street": "Đường, hẻm",
    "area": "Khu vực, tiện ích", "other": "Khác",
}
SceneLabel = Literal[
    "facade", "living", "kitchen", "bedroom", "bathroom", "stairs", "balcony", "rooftop", "yard", "street", "area", "other"]
UNSURE = 0.6  # dưới mức này coi là đoán chưa chắc, nhắc người dùng kiểm tra


class Word(BaseModel):
    text: str
    start: float
    end: float
    probability: float


class Phrase(BaseModel):
    id: str
    words: list[Word]
    edited: bool = False

    @property
    def text(self) -> str:
        return " ".join(w.text for w in self.words)

    @property
    def start(self) -> float:
        return self.words[0].start

    @property
    def end(self) -> float:
        return self.words[-1].end


class Silence(BaseModel):
    start: float
    end: float


class Transcript(BaseModel):
    kind: Literal["transcript"] = "transcript"
    phrases: list[Phrase]
    silences: list[Silence]


class Scene(BaseModel):
    id: str
    start: float
    end: float
    label: SceneLabel
    guess: SceneLabel  # nhãn máy đoán, giữ lại khi người dùng sửa
    confidence: float
    quality: float  # 0..1: nét và không rung giật
    edited: bool = False

    @property
    def sure(self) -> bool:
        return self.edited or self.confidence >= UNSURE


class SceneList(BaseModel):
    kind: Literal["scenes"] = "scenes"
    scenes: list[Scene]
