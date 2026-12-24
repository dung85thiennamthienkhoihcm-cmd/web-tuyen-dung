"""Mô hình và font miễn phí, tải một lần về máy rồi dùng ngoại tuyến.

Mỗi tệp ghim phiên bản và mã SHA-256, nên nguồn có đổi nội dung cũng không lọt vào máy.
Chỉ có tải xuống; không gửi video hay thông tin nào đi.
"""
import hashlib
import urllib.request
from pathlib import Path
from typing import Callable
from urllib.parse import quote

from .media import MediaError

_HF = "https://huggingface.co"
_GF = "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl"

# Giấy phép: mô hình Apache-2.0, font SIL OFL 1.1.
OCR_FILES = {
    "ocr_det.onnx": (
        f"{_HF}/PaddlePaddle/PP-OCRv6_small_det_onnx/resolve/28fe5895c24fd108c19eb3e8479f4ab385fbfc62/inference.onnx",
        "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e"),
    "ocr_rec.onnx": (
        f"{_HF}/PaddlePaddle/PP-OCRv6_small_rec_onnx/resolve/b8f84f0b80c529de40b4fbb3544b84fa7233a513/inference.onnx",
        "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634"),
    "ocr_rec_vi.onnx": (
        f"{_HF}/antialberteinstein/PP-OCRv6-small-rec-vi/resolve/76a961e1d7ff5841a5476e6aa3f58317ca2892b1/rec_vi.onnx",
        "1494d0e5b66ff958851e89d228a8813ae2214a42f6d7594e5b2b695678853c54"),
    "ocr_dict_vi.txt": (
        f"{_HF}/antialberteinstein/PP-OCRv6-small-rec-vi/resolve/76a961e1d7ff5841a5476e6aa3f58317ca2892b1/dict.txt",
        "3f90319ec2b643de5122efe7f4c263ba77141d8d637297098a6939eb5dd9e653"),
}

FONT_FILES = {
    "montserrat/Montserrat[wght].ttf": "0f7b311b2f3279e4eef9b2f968bcdbab6e28f4daeb1f049f4f278a902bcd82f7",
    "montserrat/Montserrat-Italic[wght].ttf": "51607f316bc020e59f03cbf51543eecffbea501c0b31d73e5b82927c5cca442c",
    "inter/Inter[opsz,wght].ttf": "29160a80ff49ddcab2c97711247e08b1fab27a484a329ce8b813d820dc559031",
    "inter/Inter-Italic[opsz,wght].ttf": "acd98e64795781b2058f07b18475e0ecee2a0fe2b42a49e2f9e37d0d6bf66ce6",
    "bevietnampro/BeVietnamPro-Bold.ttf": "7f738fe5c43c8872807b20e2d30d42163618de8a4daf7f48a939adac32c16847",
    "anton/Anton-Regular.ttf": "a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab",
    "oswald/Oswald[wght].ttf": "5b38c246e255a12f5712d640d56bcced0472466fc68983d2d0410ec0457c2817",
    "roboto/Roboto[wdth,wght].ttf": "d7598e12c5dbef095ff8272cfc55da0250bd07fbdecbac8a530b9b277872a134",
    "roboto/Roboto-Italic[wdth,wght].ttf": "9725a847af6b460ffca162ae66d20dad48b01876137947180b42d7dcd7887182",
    "lobster/Lobster-Regular.ttf": "d6568e697fd50cedc0be04d8aae4127fe95add607e7bff954ca88604be80c205",
    "nunito/Nunito[wght].ttf": "bb55a5ca5c2042335b3991af27c4d0705d0ef41cac6164ac737fd8f2a1e85207",
    "barlowcondensed/BarlowCondensed-Bold.ttf": "e476562ec9c1e16cf16475895b511f08c804f438cc9a9f80a44ea50a0eeb5b65",
    "paytoneone/PaytoneOne-Regular.ttf": "1c07073b0b578199b54c7866d55e2b631d285e8aa4bb4fbc08809d980cd49b14",
    "bangers/Bangers-Regular.ttf": "4160a7311de9342674cce9160cde9fcbb30f48190397d86ff1b70b455af65824",
    "playfairdisplay/PlayfairDisplay[wght].ttf": "c40f2293766a503bc70cce9e512ef844a4ccb7cbcde792fe2ea31d191917d8d6",
    "playfairdisplay/PlayfairDisplay-Italic[wght].ttf": "a5e26dc5e2e77fb2803a0bf02fd4f81ee136ec8dea863ccdb0c59a263b21378b",
    "sourceserif4/SourceSerif4[opsz,wght].ttf": "97b2d4da6e3cb494b5a1e66ae176914d852ccabef49e0c02c0df25f3e39aca0b",
    "sourceserif4/SourceSerif4-Italic[opsz,wght].ttf": "15fbc7e4679489a501998c3669272637a6646388ef7e4bd77eebb5bf967a1f42",
    "dancingscript/DancingScript[wght].ttf": "21808625578fe8d8cd10cb684be546dca077b27cd03a53a2f1ec11dc743c924c",
    "greatvibes/GreatVibes-Regular.ttf": "8d509802186f1b51572531ecf313e8098f9a5bfdfaca93f0c9b34467f9982d15",
}


def local_font_name(source: str) -> str:
    return source.rsplit("/", 1)[-1]


# Whisper (MIT), bản CTranslate2 chạy trên CPU.
SPEECH_SOURCES = {
    "accurate": f"{_HF}/mobiuslabsgmbh/faster-whisper-large-v3-turbo/resolve/0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf",
    "light": f"{_HF}/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120",
}
_SPEECH_FILES = {
    "accurate": {
        "config.json": "b0253ea6c0d3bea6b1e19e91a02acfd3b53f4467362efcb5a3e6b16c9b3a9b7e",
        "preprocessor_config.json": "7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711",
        "tokenizer.json": "297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd",
        "vocabulary.json": "c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1",
        "model.bin": "e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da",
    },
    "light": {
        "config.json": "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828",
        "tokenizer.json": "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab",
        "vocabulary.txt": "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913",
        "model.bin": "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671",
    },
}
# CLIP ViT-B/32 (MIT), phần nhìn ảnh.
SCENE_FILES = {
    "scene_vision.onnx": (
        f"{_HF}/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/vision_model_quantized.onnx",
        "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299"),
}
# MODNet (Apache-2.0) tách người khỏi nền; YuNet của OpenCV (MIT) tìm mặt.
RENDER_FILES = {
    "person_matting.onnx": (
        f"{_HF}/Xenova/modnet/resolve/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model.onnx",
        "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9"),
    "face_detection.onnx": (
        f"{_HF}/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx",
        "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
}


def render_files() -> dict[str, tuple[str, str]]:
    return RENDER_FILES | _font_files()


def _font_files() -> dict[str, tuple[str, str]]:
    return {local_font_name(s): (f"{_GF}/{quote(s)}", digest) for s, digest in FONT_FILES.items()}


def style_files() -> dict[str, tuple[str, str]]:
    return OCR_FILES | _font_files()


def speech_files(size: str) -> dict[str, tuple[str, str]]:
    return {f"whisper-{size}/{name}": (f"{SPEECH_SOURCES[size]}/{name}", digest) for name, digest in _SPEECH_FILES[size].items()}


def ensure(folder: Path, wanted: dict[str, tuple[str, str]], size: str, progress: Callable[[float], None] = lambda _f: None) -> None:
    """Tải những tệp còn thiếu. Tệp chỉ vào đúng tên sau khi đã khớp mã SHA-256. size: dung lượng để báo người dùng."""
    folder.mkdir(parents=True, exist_ok=True)
    missing = [name for name in wanted if not (folder / name).exists()]
    for number, name in enumerate(missing):
        url, digest = wanted[name]
        target = folder / name
        target.parent.mkdir(exist_ok=True)
        partial = target.with_name(target.name + ".part")
        try:
            with urllib.request.urlopen(url, timeout=60) as response, partial.open("wb") as out:
                total = int(response.headers.get("content-length") or 0)
                seen, received = hashlib.sha256(), 0
                while chunk := response.read(1024 * 1024):
                    seen.update(chunk)
                    out.write(chunk)
                    received += len(chunk)
                    progress((number + (received / total if total else 0)) / len(missing))
        except OSError:
            partial.unlink(missing_ok=True)
            raise MediaError(f"Lần đầu cần mạng và chỗ trống trên đĩa để tải mô hình miễn phí ({size}). Kiểm tra rồi bấm Thử lại.")
        except BaseException:  # người dùng dừng giữa chừng
            partial.unlink(missing_ok=True)
            raise
        if seen.hexdigest() != digest:
            partial.unlink(missing_ok=True)
            raise MediaError(f"Tệp {name} tải về không khớp mã kiểm tra nên đã bị bỏ.")
        partial.replace(target)
