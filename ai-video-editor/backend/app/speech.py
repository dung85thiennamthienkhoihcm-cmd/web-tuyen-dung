"""Nhận diện lời dẫn tiếng Việt bằng Whisper chạy trên máy, có mốc thời gian từng từ."""
import subprocess
import unicodedata
from pathlib import Path
from typing import Callable

import numpy as np

from .content import Phrase, Silence, Transcript, Word
from .media import SAFE_INPUT, MediaError

RATE = 16000
SILENCE = 0.7  # giây không có lời thì coi là khoảng lặng
# Gợi ý từ vựng để các từ nhà đất hay bị nghe nhầm được viết đúng.
HINT = ("Video giới thiệu nhà đất: mặt tiền, hẻm xe hơi, phòng khách, bếp, phòng ngủ, phòng tắm, "
        "ban công, sân thượng, sổ hồng, giá bán.")


def read_audio(path: Path) -> np.ndarray:
    result = subprocess.run(
        ["ffmpeg", "-v", "error", "-nostdin", *SAFE_INPUT, "-i", str(path), "-map", "0:a:0",
         "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"], capture_output=True)
    if result.returncode or not result.stdout:
        raise MediaError("Không đọc được âm thanh của video người dẫn.")
    return np.frombuffer(result.stdout, np.float32)


def transcribe(path: Path, meta: dict, model_folder: Path, progress: Callable[[str, float], None]) -> Transcript:
    if not meta["has_audio"]:
        raise MediaError("Video người dẫn không có tiếng nên không nhận diện được lời nói.")
    from faster_whisper import WhisperModel

    progress("Nghe lời dẫn", 0)
    audio = read_audio(path)
    model = WhisperModel(str(model_folder), device="cpu", compute_type="int8", local_files_only=True)
    segments, _ = model.transcribe(audio, language="vi", word_timestamps=True, vad_filter=True, beam_size=5,
                                   condition_on_previous_text=False, initial_prompt=HINT)
    words = []
    for segment in segments:
        progress("Nghe lời dẫn", min(0.99, segment.end / meta["duration"]))
        # Whisper có lúc bịa câu ở đoạn chỉ có nhạc hay tiếng ồn.
        if segment.no_speech_prob > 0.6 and segment.avg_logprob < -1:
            continue
        words += [Word(text=unicodedata.normalize("NFC", w.word.strip()), start=round(float(w.start), 3), end=round(float(w.end), 3),
                       probability=round(float(w.probability), 3)) for w in segment.words if w.word.strip()]
    if not words:
        raise MediaError("Không nghe thấy lời nói nào trong video người dẫn.")
    return Transcript(phrases=split_phrases(words), silences=find_silences(words, meta["duration"]))


def split_phrases(words: list[Word]) -> list[Phrase]:
    """Ngắt ý ở chỗ nghỉ, cuối câu, hoặc dấu phẩy khi cụm đã đủ dài để đứng một cảnh."""
    groups: list[list[Word]] = [[]]
    for word in words:
        current = groups[-1]
        if current:
            last = current[-1]
            pause = word.start - last.end
            length = last.end - current[0].start
            if pause >= 0.5 or last.text[-1] in ".?!…" or (last.text[-1] in ",;:" and length >= 1.2):
                groups.append([])
        groups[-1].append(word)
    return [Phrase(id=f"p{i + 1}", words=g) for i, g in enumerate(groups)]


def find_silences(words: list[Word], duration: float) -> list[Silence]:
    edges = [0.0, *[t for w in words for t in (w.start, w.end)], duration]
    return [Silence(start=a, end=b) for a, b in zip(edges[::2], edges[1::2]) if b - a >= SILENCE]


def rewrite(phrase: Phrase, text: str) -> Phrase:
    """Người dùng sửa chữ: giữ mốc thời gian nếu số từ không đổi, nếu đổi thì chia lại theo độ dài từ."""
    tokens = unicodedata.normalize("NFC", text).split()
    if len(tokens) == len(phrase.words):
        words = [w.model_copy(update={"text": t, "probability": 1.0}) for w, t in zip(phrase.words, tokens)]
    else:
        ends = np.cumsum([len(t) + 1 for t in tokens]) / sum(len(t) + 1 for t in tokens)
        times = phrase.start + np.concatenate([[0], ends]) * (phrase.end - phrase.start)
        words = [Word(text=t, start=round(float(a), 3), end=round(float(b), 3), probability=1.0)
                 for t, a, b in zip(tokens, times, times[1:])]
    return Phrase(id=phrase.id, words=words, edited=True)
