"""Hiểu câu lệnh sửa video bằng tiếng Việt (có dấu hoặc không dấu) và đổi thành danh sách Command.

Dùng luật ngôn ngữ riêng cho việc dựng video, không dùng mô hình ngôn ngữ: chạy tức thì, cùng câu luôn cho cùng kết quả.
Vế nào không hiểu thì cả câu bị từ chối và nói rõ vế đó, thay vì đoán rồi sửa nhầm.
"""
import re
import unicodedata
from dataclasses import dataclass

from .commands import Command


class Forbidden(Exception):
    """Vế này dặn đừng làm gì đó: không phải một lệnh."""


class NotUnderstood(Exception):
    """Không hiểu hoặc chưa hỗ trợ; thông báo dành cho người dùng."""


HELP = ("Tôi chưa hiểu \"{part}\", nên chưa sửa gì. Bạn thử nói như: \"đổi chữ giá sang màu vàng\", \"chữ mở đầu thành: Nhà đẹp quận 7\", "
        "\"đoạn nói về phòng khách chèn cảnh phòng khách\", \"bỏ cảnh bếp\", \"cắt khoảng lặng\", \"hoàn tác\".")


def fold(text: str) -> str:
    """Bỏ dấu, chữ thường; độ dài giữ nguyên để đối chiếu vị trí với câu gốc."""
    out = []
    for ch in unicodedata.normalize("NFC", text):
        base = unicodedata.normalize("NFD", ch)[0].lower()
        out.append("d" if base == "đ" else base if len(base) == 1 else ch)
    return "".join(out)


SCENES = [  # (nhãn, mẫu không dấu)
    ("living", r"phong khach|sofa"), ("kitchen", r"(?:nha |phong |khu )?bep|phong an|ban an"), ("bedroom", r"phong ngu"),
    ("bathroom", r"phong tam|nha tam|nha ve sinh|phong ve sinh|toilet|wc"), ("stairs", r"cau thang"), ("balcony", r"ban cong"),
    ("rooftop", r"san thuong"), ("yard", r"san vuon|san sau|ho boi|khu vuon"), ("facade", r"mat tien|ben ngoai nha|truoc nha"),
    ("street", r"hem|con duong|duong truoc nha|ngo\b"), ("area", r"tien ich|khu vuc xung quanh|xung quanh|flycam|toan canh khu"),
]
ANY_SCENE = "|".join(f"(?:{p})" for _, p in SCENES)
COLORS = [("green", r"xanh la(?: cay)?|xanh luc"), ("blue", r"xanh duong|xanh nuoc bien|xanh da troi|xanh bien|xanh lam"), ("white", "trang"),
          ("black", "den"), ("red", "do"), ("orange", "cam"), ("yellow", r"vang(?: gold)?"), ("purple", "tim"), ("pink", "hong")]
ACCENTED = {"white": "trắng", "black": "đen", "red": "đỏ", "orange": "cam", "yellow": "vàng", "purple": "tím", "pink": "hồng"}
KINDS = [("cut", r"cat thang|cat cung|cat thuong|don gian|binh thuong"), ("blur", r"nhoe|lia|blur|mo nhoe"), ("flash", r"chop|flash|sang trang"),
         ("fade_black", r"toi dan|den dan|mo dan|fade")]
ME = r"(?:toi|minh|em|anh|chi|nguoi dan|nguoi noi)"
SELECTED = r"\b(?:chu|doan|cum|canh|hinh|cau|cai|cho|dong)(?: chu| hinh)? (?:nay|do|dang chon)\b"
VERBS = (r"doi|sua|xoa|bo|cat|them|chen|cho|lam|dua|tang|giam|phong|thu|xuat|xem|hien|thay|chuyen|dat|de|to|nho|mau|viet|in hoa|nam|len|xuong|"
         r"khong|dung|giu|tranh|hoan tac|an|tat|nang|ha|keo|chinh")
NUMBER = r"(\d+(?:[.,:]\d+)?)"

UNSUPPORTED = [
    (r"\bnhac\b(?! (?:toi|den|ve|lai))|am nhac|bai hat|hieu ung am thanh|\bsfx\b|tieng (?:whoosh|dong)", "Ứng dụng chưa có nhạc nền và hiệu ứng âm thanh, nên chưa chỉnh được. Video hiện chỉ có giọng gốc của bạn."),
    (r"giong (?:doc )?(?:ai|may|khac|nu|nam)\b|long tieng|avatar|doi giong|thay giong", "Ứng dụng luôn giữ hình và giọng thật của người dẫn, không thay bằng giọng máy hay avatar."),
    (r"am luong|to tieng|nho tieng|tieng (?:to|nho)|giong (?:to|nho)", "Chưa chỉnh được âm lượng. Giọng của bạn đang được giữ nguyên như file gốc."),
    (r"tua nhanh|cham lai|toc do|slow|nhanh hon|\bx2\b", "Chưa đổi được tốc độ video. Muốn video ngắn hơn, bạn có thể nhắn \"cắt khoảng lặng\"."),
    (r"\bfont\b|phong chu|kieu chu khac", "Chat chưa đổi được font. Bạn bấm chọn cụm chữ rồi đổi Kiểu chữ, hoặc sửa font ở trang Phong cách."),
    (r"bo loc|filter|sang hon|toi hon|do sang|chinh mau (?:video|hinh)|zoom", "Chưa chỉnh được màu sắc, độ sáng hay phóng to hình bằng chat."),
    (r"thong tin can nha|tu viet|viet giup|nghi giup|goi y (?:chu|noi dung)", "Tôi không tự viết thông tin nhà đất để tránh sai sự thật. Hãy nhắn đúng nội dung bạn muốn, ví dụ: đổi chữ mở đầu thành \"...\"."),
]


@dataclass
class Clause:
    raw: str  # nguyên văn
    text: str  # không dấu, đoạn trong ngoặc kép thay bằng ký hiệu
    quotes: list[str]


def understand(message: str, on_screen: list[str], now: float, has_text_selected: bool) -> list[Command]:
    """on_screen: các chữ đang có trên hình. now: vị trí đang xem, dùng khi thêm chữ mà không nói lúc nào."""
    message = unicodedata.normalize("NFC", message).strip()
    commands: list[Command] = []
    clauses = split(message)
    skipped = []
    complaint: Command | None = None
    waiting = clauses[::-1]
    while waiting:
        clause = waiting.pop()
        previous = complaint or (commands[-1] if commands else None)
        try:
            command = parse(clause, on_screen, now, has_text_selected, previous)
        except Forbidden:
            skipped.append(clause)
            continue
        complaint = None
        if command is not None and command.do == "delete_text" and waiting and re.search(r"khong (?:thich|muon)", clause.text):
            complaint = command  # "không thích chữ sau lưng, đưa ra trước": vế sau mới là việc cần làm
        elif command is not None and command != previous:
            if previous and previous.do == command.do == "style_text" and previous.where == command.where:
                commands[-1] = previous.model_copy(update=command.model_dump(exclude_none=True))
            else:
                commands.append(command)
        elif command is not None:
            continue
        elif re.search(r"che mat|giu nguyen|giu lai|khong (?:mat|doi)|cam on|nha$|^(?:nhe|nha|di|a|ok|giup (?:toi|minh)|nghe ro.*|cho nhanh)$", clause.text):
            skipped.append(clause)  # điều kiện kèm theo, luôn được đảm bảo sẵn
        elif waiting:
            waiting.append(join(clause, waiting.pop()))  # vế này mới nêu bối cảnh, việc cần làm nằm ở vế sau
        else:
            raise NotUnderstood(HELP.format(part=clause.raw.strip(" ,.")))
    if not commands:
        if any("che mat" in c.text for c in skipped):
            return [Command(do="like_sample", where=place_of(clauses[0], on_screen) or "all")]
        raise NotUnderstood(HELP.format(part=message))
    return commands


def split(message: str) -> list[Clause]:
    """Tách câu thành các vế, không tách bên trong ngoặc kép hay bên trong nội dung chữ mới."""
    quotes: list[str] = []

    def hide(m):
        quotes.append(next(g for g in m.groups() if g is not None).strip())
        return f" §{len(quotes) - 1}§ "
    text = re.sub(r"\"([^\"]+)\"|“([^”]+)”|(?<!\w)'([^']+)'(?!\w)|‘([^’]+)’|«([^»]+)»", hide, message)
    folded = fold(text)
    # "thành: nội dung" không có ngoặc: lấy tới hết câu hoặc tới "rồi ...".
    subject = r"\b(?:chu|cau|dong|tieu de|noi dung|phu de)\b"
    target = r"(?:\bthanh(?: la)?|\bla(?=\s*:)|(?<=\w):)\s*:?\s*"
    # "Thạnh" bỏ dấu trùng với "thành" nên phải che đi trước khi tìm.
    masked = re.sub(r"th[ạáãả]nh", "-----", text.lower())
    masked = "".join(a if b == "-" else c for a, b, c in zip(masked, masked, folded))
    if (m := re.search(subject + r".*?" + target, masked)) and "§" not in folded[m.end():]:
        rest = folded[m.end():]
        stop = re.search(r"[,.;]?\s+(?:roi|sau do)\s+(?=" + VERBS + r")", rest)
        content = text[m.end():m.end() + (stop.start() if stop else len(rest))].strip(" .,")
        plain = fold(content)
        styled = re.fullmatch(r"(?:mau )?(?:" + "|".join(p for _, p in COLORS + KINDS) + r")(?: (?:di|nha|nhe|het|dam|nhat))*|(?:chu |viet |in )?(?:hoa|thuong)(?: het)?", plain)
        if content and not styled and not re.match(r"mau ", plain):
            quotes.append(content)
            tail = text[m.end():][stop.start():] if stop else ""
            text = text[:m.end()] + f" §{len(quotes) - 1}§ " + tail
            folded = fold(text)
    cuts, at = [], 0
    pattern = (r"\s*(?:[,.;\n]+\s*|\s)(?:roi|sau do|xong)(?: thi)? (?=" + VERBS + r")|[;\n]+|\.(?=\s|$)|,\s*(?:nhung |va |ma |dong thoi )?(?=(?:" + VERBS
               + r")\b)|\s(?:va|nhung|dong thoi)(?: la)? (?=(?:" + VERBS + r")\b)")
    for m in re.finditer(pattern, folded):
        cuts.append((at, m.start()))
        at = m.end()
    cuts.append((at, len(text)))
    parts = []
    for a, b in cuts:
        if not folded[a:b].strip(" ,."):
            continue
        shown = re.sub(r" ?§(\d+)§ ?", lambda m: f" \"{quotes[int(m[1])]}\" ", text[a:b]).strip()
        part = Clause(shown, " ".join(folded[a:b].split()).strip(" ,.!"), quotes)
        if parts and re.fullmatch(r"(?:bo|xoa|tat|go|cat)(?: het)?(?: (?:di|nha|nhe|giup|minh|toi|luon))*", part.text):
            part = join(parts.pop(), part)  # "mấy cái chuyển cảnh nhòe quá, bỏ đi" là một ý
        parts.append(part)
    return parts


def join(a: Clause, b: Clause) -> Clause:
    return Clause(f"{a.raw}, {b.raw}", f"{a.text} {b.text}", a.quotes)


def scene_in(text: str) -> str | None:
    found = [(m.start(), label) for label, p in SCENES if (m := re.search(rf"\b(?:{p})\b", text))]
    return min(found)[1] if found else None


def seconds(value: str) -> float:
    if ":" in value:
        m, s = value.split(":")
        return int(m) * 60 + float(s)
    return float(value.replace(",", "."))


def time_in(text: str) -> str | None:
    m = re.search(rf"(?:tu )?(?:giay |luc )?(?:thu )?{NUMBER}\s*(?:giay|s)?\s*(?:den|toi|-|cho den|cho toi)\s*(?:giay )?(?:thu )?{NUMBER}", text)
    if m and re.search(r"giay|:|\d ?s\b", m.group()):
        a, b = sorted(map(seconds, m.groups()))
        return f"time:{a:g}-{b:g}" if b > a else f"time:{a:g}"
    m = re.search(rf"giay (?:thu )?{NUMBER}|(?:luc|tai|phut)\s+(?:thu )?{NUMBER}(?:\s*(?:giay|s)\b)?|(\d+:\d\d)", text)
    if m:
        return f"time:{seconds(next(g for g in m.groups() if g)):g}"
    if m := re.search(rf"{NUMBER} giay (dau|cuoi)", text):
        return f"time:0-{seconds(m[1]):g}" if m[2] == "dau" else None
    return None


def place_of(clause: Clause, on_screen: list[str], texts: bool = True) -> str | None:
    """Chỗ người dùng nhắm tới, chưa kể trường hợp nhắm vào hình căn nhà."""
    t = clause.text
    if found := time_in(t):
        return found
    if re.search(SELECTED, t):
        return "selected"
    if texts:
        if m := re.search(r"(?:chu|cum|tu|cau|dong|phu de)(?: co)?(?: chu)? §(\d+)§", t):
            return f"text:{clause.quotes[int(m[1])]}"
        if re.search(r"\bchu (?:lon|to|bu)\b(?! (?:len|hon|ra|qua|nua|them|gap|thanh|chut|bang))|(?:sau|dang sau|phia sau) (?:lung|nguoi)|tieu de", t):
            return "title"
    if re.search(r"mo dau|dau tien|(?:doan|luc|chu|cau|phan|khuc|ngay|dong|hinh|canh) dau\b|dau (?:video|clip|phim)|\bhook\b", t):
        return "first"
    if re.search(r"(?:doan|luc|chu|cau|phan|khuc|dong|o|hinh|canh) (?:cuoi|ket)\b|ket thuc|cuoi (?:cung|video|clip|phim)|doan ket", t):
        return "last"
    if re.search(r"(?:doan|phan|khuc|o) giua(?! (?:man|khung|hinh))|giua (?:video|clip)", t):
        return "middle"
    if texts:
        if re.search(r"phu de|\bsub\b|chu (?:chay|ben duoi|phia duoi)\b", t):
            return "caption"
        # Chữ đang có trên hình được nhắc nguyên văn: "chữ bình thạnh", "chữ sổ hồng".
        if m := re.search(r"\b(?:chu|cum|tu|dong) (.+)", t):
            tokens = re.findall(r"[\w.,]+", m[1])
            screens = [" " + " ".join(re.findall(r"[\w.,]+", fold(s))) + " " for s in on_screen]
            for n in range(min(6, len(tokens)), 0, -1):
                phrase = " ".join(tokens[:n])
                generic = r"gia(?: ban| tien)?|mau|to|lon|nho|len|xuong|nay|do|cho|trong|thanh|sang|hoa|thuong|o|cua|bi|hoi|dang|nam|ra|chay"
                if re.fullmatch(generic, phrase):
                    continue
                if any(f" {phrase} " in s for s in screens):
                    raw = re.search(r"\s+".join(map(re.escape, tokens[:n])), fold(clause.raw))
                    return "text:" + (clause.raw[raw.start():raw.end()] if raw else phrase)
    if re.search(r"(?<!danh )\bgia\b(?! tri| dinh| vi| nhu)", t):
        return "price"
    if re.search(r"phap ly|so hong|so do\b", t):
        return "legal"
    if re.search(r"lien he|keu goi", t):
        return "contact"
    if re.search(r"tat ca|toan bo|ca video|\bhet\b|\bmoi\b|\bcac\b|\bnhung\b|\bmay\b|ca clip|xuyen suot", t):
        return "all"
    return None


def style_of(clause: Clause) -> dict:
    t, raw = clause.text, unicodedata.normalize("NFC", clause.raw).lower()
    look: dict = {}
    for name, pattern in COLORS:
        accent = ACCENTED.get(name)
        # Chữ có dấu thì phải đúng dấu, tránh nhầm "đó" với "đỏ", "cám" với "cam".
        named = re.search(rf"mau(?: chu)?(?: (?:sang|thanh|la|qua))? (?:{pattern})\b", t)
        loose = re.search(rf"(?:sang|thanh|cho|to|doi) (?:{pattern})\b", t) and (accent is None or re.search(rf"\b{accent}\b", raw))
        if named or loose:
            look["color"] = name
            break
    percent = re.search(r"(\d+)\s*(?:%|phan tram)", t)
    smaller = re.search(r"nho (?:lai|hon|bot|xuong|di|thoi)|thu nho|giam (?:co|kich|size)|(?:to|lon) (?:qua|the)\b|(?:be|be be) (?:lai|hon)|hoi (?:to|lon)", t)
    bigger = re.search(r"\b(?:to|lon|bu) (?:len|hon|ra|nua|chut|them)|phong (?:to|lon)|tang (?:co|kich|size|len)|(?:hoi|bi|qua) (?:nho|be)|(?:nho|be) (?:qua|xiu|the)|kho (?:doc|nhin)", t)
    if percent:
        value = int(percent[1])
        if re.search(r"(?:con|bang|thanh)\s*\d+\s*(?:%|phan tram)", t):
            look["size"] = value
        elif smaller or "giam" in t or bigger or "tang" in t:
            look["size"] = 100 - value if (smaller or "giam" in t) and not re.search(r"tang|to len", t) else 100 + value
    elif re.search(r"gap doi|to gap 2", t):
        look["size"] = 200
    elif re.search(r"(?:con|bang|giam|nho).*mot nua", t):
        look["size"] = 50
    elif smaller:
        look["size"] = "smaller"
    elif bigger:
        look["size"] = "bigger"
    if re.search(r"len (?:tren cung|dau|tren dau|phia tren|sat tren)|tren cung|o (?:phia )?tren\b", t):
        look["position"] = "top"
    elif re.search(r"xuong (?:duoi cung|duoi|phia duoi|day)|duoi cung|o (?:ben |phia )?duoi\b", t) and "xuong duoi mot chut" not in t:
        look["position"] = "bottom"
    elif re.search(r"(?:ra|vao|o|nam) (?:chinh )?giua(?: man| khung| hinh|$)|giua (?:man|khung|hinh)", t):
        look["position"] = "middle"
    elif re.search(r"len cao|len tren|cao (?:hon|len)|nang .*len|nhich len|day len|dich len", t):
        look["position"] = "up"
    elif re.search(r"thap (?:hon|xuong)|ha .*xuong|nhich xuong|dich xuong|day xuong|xuong (?:mot |chut|ti)|xuong duoi mot chut", t):
        look["position"] = "down"
    if re.search(r"(?:ra |len |nam |phia |dang )?truoc (?:nguoi|mat|lung|minh|toi)|(?:dua|cho|de|chuyen)\b.*\b(?:ra|len|phia) truoc", t):
        look["layer"] = "front"
    elif re.search(r"(?:ra|nam|xuong|vao|de|dat|cho|o) (?:o )?(?:phia |dang )?sau (?:lung|nguoi)", t) and not re.search(r"khong|dung|\bbo\b|xoa", t):
        look["layer"] = "behind"
    if re.search(r"(?:viet|in|chu) hoa", t):
        look["case"] = "normal" if re.search(r"(?:bo|khong|dung) (?:viet|in|chu) hoa", t) else "upper"
    elif re.search(r"(?:viet|chu) thuong", t):
        look["case"] = "normal"
    return look


def parse(clause: Clause, on_screen: list[str], now: float, has_text_selected: bool, previous: Command | None) -> Command | None:
    t = clause.text
    # "Dùng cảnh bếp" và "đừng ..." viết không dấu giống nhau, nên chỉ coi là cấm khi theo sau là động từ.
    if re.search(r"\b(?:khong|dung|chua|khoi)(?: (?:can|nen|co|phai|duoc|bao gio))? (?:cat|xoa|bo|doi|sua|them|chen|thay|xuat|tat|cho|de|lam|hoan tac)\b", t):
        raise Forbidden
    remove = re.search(r"\b(?:bo|xoa|tat|an|go|loai|khong (?:can|muon|thich|lay|dung))\b", t)
    if previous and (previous.do == "show_presenter" and re.search(rf"^(?:de|cho|chi|con)\b.*{ME}\b", t)
                     or previous.do == "show_scene" and re.search(r"^(?:chen|them|cho|gan)(?: no)? (?:vo|vao)\b", t)):
        return previous  # nhắc lại cùng một ý
    if re.search(r"hoan tac|\bundo\b|quay (?:lai|ve) (?:nhu (?:cu|truoc)|buoc truoc|ban truoc)|(?:tra|de) (?:lai |ve )?nhu (?:cu|truoc|ban dau)|bo (?:thao tac|buoc|thay doi) (?:vua|do)", t):
        return Command(do="undo")
    if re.search(r"\bredo\b|lam lai (?:buoc|thao tac|cai|thay doi)|^lam lai$", t):
        return Command(do="redo")
    quoted = re.findall(r"§(\d+)§", t)
    if not quoted:
        for pattern, answer in UNSUPPORTED:
            if re.search(pattern, t):
                raise NotUnderstood(answer)
    if re.search(r"xem (?:thu|truoc|nhanh|lai)|preview", t):
        return Command(do="preview")
    if re.search(r"\bxuat\b(?! hien)|\brender\b|tai video ve|tai ve", t):
        return Command(do="export")
    silence = r"khoang lang|im lang|cho lang|doan lang|khoang trong|cho (?:nghi|ngung|dung)|khoang nghi|im re"
    if re.search(silence, t):
        if re.search(r"khong cat|dung cat|giu", t) and not re.search(r"\bcat\b.*(?:khoang|im|lang)", t):
            return None
        return Command(do="cut_silence", where=place_of(clause, on_screen, False) or "all")

    about_text = re.search(r"\b(?:chu|phu de|tieu de|dong|cum tu|cau chu|\bsub\b|text)\b", t)
    if re.search(r"giong (?:nhu |voi |het )?(?:video )?mau|nhu (?:video )?mau\b|theo (?:video )?mau\b|kieu (?:cua )?(?:video )?mau", t):
        return Command(do="like_sample", where=place_of(clause, on_screen) or "all")

    # Chuyển cảnh
    kind = next((k for k, p in KINDS if re.search(rf"\b(?:{p})\b", t)), None)
    if re.search(r"chuyen canh|transition|(?:hieu ung|kieu) (?:lia|nhoe|chop|toi|mo|fade|flash)|cat thang", t) and not about_text:
        if remove:
            kind = "cut"
        if kind is None:
            raise NotUnderstood("Bạn muốn chuyển cảnh kiểu nào: cắt thẳng, lia nhòe, chớp sáng hay tối dần?")
        return Command(do="transition", kind=kind, where=place_of(clause, on_screen, False) or "all")

    if quoted or about_text:
        if command := _text_command(clause, on_screen, now, has_text_selected, bool(remove), quoted, bool(about_text)):
            return command
    where = place_of(clause, on_screen, False)

    # Cắt bỏ một khoảng thời gian
    if re.search(r"\b(?:cat|xoa|bo)\b", t) and where and where.startswith("time:") and "-" in where and not re.search(r"\bcanh\b|\bhinh\b", t):
        return Command(do="cut_range", where=where)

    # Hình: cảnh nhà hoặc người dẫn
    if re.search(r"\b(?:truoc|sau) (?:doan|canh|khi|luc|phan)\b", t):
        raise NotUnderstood("Hãy nói rõ vị trí bằng giây, ví dụ: \"chèn cảnh ban công ở giây 12\".")
    if remove and re.search(r"\b(?:canh|hinh)\b", t) and where and where.startswith("time:") and not re.search(ANY_SCENE, t):
        return Command(do="show_presenter", where=where)
    about = re.search(rf"(?:noi|nhac|ke|gioi thieu|dan)(?: chuyen)?(?: (?:ve|toi|den|qua))? (?:cai |khu )?({ANY_SCENE})", t)
    rest = t[:about.start()] + " | " + t[about.end():] if about else t
    shown = [m for m in re.finditer(rf"(?:canh|hinh|clip|video|doan phim|hinh anh|xem|quay|hien|chen|thay)(?: (?:cua|cai|quay|ra|bang|vao|anh))* ({ANY_SCENE})", rest)]
    scene = scene_in(shown[-1][1]) if shown else None
    spoken = f"scene:{scene_in(about[1])}" if about else None
    if about and re.search(r"khong (?:thay|co|hien)|thieu", rest):
        return Command(do="show_scene", scene=spoken[6:], where=spoken)
    if scene and remove and not re.search(r"\bthay\b|\bchen\b|\bthem\b", t):
        return Command(do="show_presenter", where=spoken or (where if where not in (None, "all") else None) or f"scene:{scene}")
    if scene and re.search(r"chen|them|\bcho\b|hien|thay|doi|dung|dat|\bde\b|chieu|lay|gan|bang", t):
        if len(shown) > 1 and re.search(r"thay|doi", t) and not spoken:
            spoken = f"scene:{scene_in(shown[0][1])}"
        return Command(do="show_scene", scene=scene, where=spoken or (where if where not in (None, "all") else None) or f"scene:{scene}")
    if re.search(rf"(?:hien|thay|cho|chen|de|chieu|dung)(?: \w+){{0,3}} (?:mat |hinh |canh |lai )?{ME}\b|{ME} (?:xuat hien|hien|len hinh)|(?:mat|hinh|canh) {ME}\b|xuat hien lai", t) and not re.search("che mat", t):
        if spoken or where:
            return Command(do="show_presenter", where=spoken or where)
        raise NotUnderstood("Bạn muốn người dẫn hiện ở đoạn nào? Ví dụ: \"cho tôi xuất hiện ở đoạn cuối\" hoặc \"ở giây 12\".")

    # Vế nối tiếp: "... màu cam và to lên"
    look = style_of(clause)
    if look and previous and previous.do in ("style_text", "like_sample", "set_text", "add_text", "delete_text") and where is None:
        return Command(do="style_text", where=previous.where if previous.do != "set_text" or previous.where in ("first", "last", "selected") else f"text:{previous.text}", **look)
    if look and (where == "price" or has_text_selected and where in (None, "selected") or "color" in look and where):
        return Command(do="style_text", where=where or "selected", **look)
    return None


def _text_command(clause: Clause, on_screen, now, has_text_selected, remove, quoted, about_text) -> Command | None:
    t = clause.text
    look = style_of(clause)
    aim = t
    if look.get("layer") == "behind":  # "ra sau lưng" là nơi cần đưa tới, không phải chữ cần tìm
        aim = re.sub(r"(?:ra |nam |vao |o |phia |dang )*sau (?:lung|nguoi)(?: \w+)?", " ", t)
    adding = quoted and re.search(r"\b(?:them|chen|gan|dat)\b", t) and not re.search(r"\bthanh\b", t)
    if adding:
        aim = re.sub(r"§\d+§", " ", t)
    where = place_of(Clause(clause.raw, " ".join(aim.split()), clause.quotes), on_screen)
    if not quoted and re.search(r"\bva\b", t) and (look or remove):
        raise NotUnderstood("Bạn nhắc tới nhiều chỗ chữ trong một ý. Hãy nhắn từng chỗ một để tôi không sửa nhầm.")
    change = re.search(r"\b(?:doi|sua|thay|chinh|ghi|viet|de)\b|\bthanh\b|§ ?:|: ?§", t)
    if adding:
        text = clause.quotes[int(quoted[-1])]
        spot = where if where and where not in ("all", "title", "caption", "price", "legal", "contact") and not where.startswith("text:") else f"time:{now:.2f}"
        return Command(do="add_text", where=spot, text=text)
    if quoted and change and not remove:
        content = clause.quotes[int(quoted[-1])]
        if len(quoted) > 1:
            where = f"text:{clause.quotes[int(quoted[0])]}"
        elif where and where.startswith("text:") and plain_equal(where[5:], content):
            where = None
        if where in (None, "all"):
            if not has_text_selected:
                raise NotUnderstood("Bạn muốn đổi cụm chữ nào? Hãy bấm chọn cụm chữ trên timeline, hoặc nói rõ: \"chữ mở đầu\", \"chữ cuối\", \"chữ phòng khách\".")
            where = "selected"
        return Command(do="set_text", where=where, text=content)
    if re.search(r"\b(?:them|chen)\b.*\bchu\b", t) and not quoted:
        raise NotUnderstood("Bạn muốn thêm chữ gì? Hãy đặt trong ngoặc kép, ví dụ: thêm chữ \"Hẻm xe hơi\" ở giây 8.")
    if look and not (remove and look.keys() <= {"layer"} and look.get("layer") == "behind"):
        if where is None or where == "legal" and not re.search("phap ly|so (?:hong|do)", t):
            where = "all"
        return Command(do="style_text", where=where, **look)
    if remove or re.search(r"\bcat\b", t):
        if quoted and not (where and where.startswith("text:")):
            where = f"text:{clause.quotes[int(quoted[0])]}"
        if scene_label := scene_in(t):
            where = where if where not in (None, "all") else f"scene:{scene_label}"
        if where is None:
            if re.search(r"(?:bo|xoa|tat)(?: het| di)? (?:chu|phu de)(?: (?:di|het|nha|nhe))*$", t):
                where = "all"
            else:
                return None
        return Command(do="delete_text", where=where)
    return None


def plain_equal(a: str, b: str) -> bool:
    return fold(a).strip() == fold(b).strip()
