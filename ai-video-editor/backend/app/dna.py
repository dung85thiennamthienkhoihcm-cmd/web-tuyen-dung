"""Cấu trúc Style DNA. Mỗi thuộc tính có giá trị, độ tin cậy và nguồn (máy đo, ước lượng hay người dùng sửa)."""
from typing import Annotated, Generic, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from .fonts import FONTS

T = TypeVar("T")
Unit = Annotated[float, Field(ge=0, le=1)]
Hex = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Attr(Strict, Generic[T]):
    value: T
    confidence: Unit
    source: Literal["measured", "estimated", "user"] = "measured"


class Gradient(Strict):
    direction: Literal["horizontal", "vertical"]
    start: Hex
    end: Hex


class Stroke(Strict):
    color: Hex
    width: Annotated[float, Field(ge=0, le=0.5)]  # theo cỡ chữ


class Range(Strict):
    low: float
    high: float


class Animation(Strict):
    kind: Literal["none", "fade", "scale_up", "scale_down", "slide_up", "slide_down", "slide_left", "slide_right", "blur"]
    duration: Annotated[float, Field(ge=0, le=5)]
    easing: Literal["linear", "ease_out", "ease_in"] = "ease_out"


class Sample(Strict):
    """Bằng chứng: chữ đã thấy ở đâu trong video mẫu."""
    text: str
    word: str = ""  # từ mang kiểu chữ này trong dòng
    start: float
    end: float
    box: tuple[float, float, float, float]  # x, y, rộng, cao; 0..1
    frame: str | None = None


class TextStyle(Strict):
    id: Annotated[str, StringConstraints(pattern=r"^[a-z0-9-]{1,40}$")]
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    font: Attr[str]
    weight: Attr[Annotated[int, Field(ge=100, le=900)]]
    size: Attr[Annotated[float, Field(gt=0, le=0.5)]]  # cỡ font / chiều cao khung hình
    tracking: Attr[Annotated[float, Field(ge=-0.3, le=1)]]  # giãn chữ, theo em
    line_height: Attr[Annotated[float, Field(ge=0.3, le=4)]]
    letter_case: Attr[Literal["upper", "title", "lower", "mixed"]]
    color: Attr[Hex]
    gradient: Attr[Gradient | None]
    stroke: Attr[Stroke | None]
    shadow: Attr[Unit]  # độ đậm bóng, 0 = không có
    x: Attr[Unit]  # tâm chữ
    y: Attr[Unit]
    align: Attr[Literal["left", "center", "right"]]
    rotation: Attr[Annotated[float, Field(ge=-180, le=180)]]
    layer: Attr[Literal["front", "behind_person"]]
    reveal: Attr[Literal["line", "word"]]  # hiện cả cụm hay từng từ
    animation_in: Attr[Animation]
    animation_out: Attr[Animation]
    duration: Attr[Range]  # giây mỗi cụm chữ
    words: Attr[Range]  # số từ mỗi dòng
    screen_time: float
    samples: list[Sample]

    @field_validator("font")
    @classmethod
    def known_font(cls, font):
        if font.value not in FONTS:
            raise ValueError("Font không có trong danh sách.")
        return font


class Transition(Strict):
    kind: Literal["cut", "blur", "flash", "fade_black"]
    count: int
    share: Unit
    duration: float


class StyleDNA(Strict):
    version: Literal[1] = 1
    duration: float
    aspect_ratio: float
    text_styles: Annotated[list[TextStyle], Field(max_length=20)]
    text_colors: Attr[list[Hex]]
    background_colors: Attr[list[Hex]]
    safe_area: Attr[tuple[Unit, Unit, Unit, Unit]]  # lề trái, trên, phải, dưới
    cuts: list[float]
    shot_length: Attr[Range]
    average_shot: Attr[float]
    transitions: Attr[list[Transition]]
    text_coverage: Attr[Unit]  # phần thời lượng có chữ
    loudness: Attr[float | None]  # LUFS
    loudness_range: Attr[float | None]
    notes: list[str]
