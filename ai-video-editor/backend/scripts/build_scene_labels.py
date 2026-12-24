"""Tạo app/scene_labels.npy: véc-tơ mô tả từng loại cảnh, tính sẵn để ứng dụng khỏi tải bộ mã hóa chữ của CLIP.

Chỉ chạy lại khi sửa PROMPTS. Cần text_model.onnx và tokenizer.json của Xenova/clip-vit-base-patch32:
    python scripts/build_scene_labels.py <thư mục chứa hai tệp đó>
"""
import sys
from pathlib import Path

import numpy as np
import onnxruntime
from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from app.scenes import MODEL_LABELS  # noqa: E402

PROMPTS = {
    "facade": ["the front exterior of a house", "a house facade seen from the street", "the outside of a townhouse with a garage"],
    "living": ["a living room with a sofa and tv", "an empty open living room with a fireplace", "a spacious living room interior"],
    "kitchen": ["a kitchen with cabinets and a stove", "a kitchen sink and countertop", "a kitchen island"],
    "bedroom": ["a bedroom with a bed", "a bedroom interior with a wardrobe"],
    "bathroom": ["a bathroom with a shower", "a bathtub in a bathroom", "a toilet and bathroom sink"],
    "stairs": ["a staircase inside a house", "indoor stairs with a railing"],
    "balcony": ["a balcony of a house with a railing", "a small balcony with plants"],
    "rooftop": ["a rooftop terrace on top of a house", "a flat rooftop with city view"],
    "yard": ["a backyard with grass", "a garden with trees behind a house", "a swimming pool in a backyard"],
    "street": ["a narrow alley between houses", "a residential street with parked motorbikes", "a road in front of houses"],
    "area": ["an aerial drone view of a neighborhood", "a shopping center or supermarket", "a school or a market street"],
}
FRAMES = ("a photo of {}.", "a real estate video frame showing {}.")

folder = Path(sys.argv[1])
tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
model = onnxruntime.InferenceSession(str(folder / "text_model.onnx"))


def embed(text: str) -> np.ndarray:
    vector = model.run(["text_embeds"], {"input_ids": np.array([tokenizer.encode(text).ids], np.int64)})[0][0]
    return vector / np.linalg.norm(vector)


rows = []
for label in MODEL_LABELS:
    mean = np.mean([embed(frame.format(prompt)) for prompt in PROMPTS[label] for frame in FRAMES], axis=0)
    rows.append(mean / np.linalg.norm(mean))
np.save(ROOT / "app" / "scene_labels.npy", np.array(rows, np.float32))
