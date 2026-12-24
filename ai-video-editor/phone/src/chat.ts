/** Hiểu câu lệnh sửa video bằng tiếng Việt, có dấu hoặc không dấu. Chuyển từ backend/app/assistant.py; hai bản dùng chung bộ câu kiểm thử chat.cases.json.
 * Vế nào không hiểu thì cả câu bị từ chối, thay vì đoán rồi sửa nhầm. */
import type { Label } from "./plan.ts";

export type Color = "white" | "black" | "red" | "orange" | "yellow" | "green" | "blue" | "purple" | "pink";
export type Kind = "cut" | "blur" | "flash" | "fade_black";
export interface Command {
  do: "set_text" | "style_text" | "delete_text" | "add_text" | "show_scene" | "show_presenter" | "transition" | "cut_silence" | "cut_range" | "like_sample" | "undo" | "redo" | "export" | "preview";
  where: string; // all, first, middle, last, title, caption, keyword, price, legal, contact, selected, scene:<loại>, time:<a>[-<b>], text:<chữ>
  text?: string; color?: Color; size?: "bigger" | "smaller" | number; position?: "top" | "middle" | "bottom" | "up" | "down";
  layer?: "front" | "behind"; case?: "upper" | "normal"; scene?: Label; kind?: Kind;
}
export class NotUnderstood extends Error {}
class Forbidden extends Error {} // vế này dặn đừng làm gì đó: không phải một lệnh

const help = (part: string) => `Tôi chưa hiểu "${part}", nên chưa sửa gì. Bạn thử nói như: "đổi chữ giá sang màu vàng", "chữ mở đầu thành: Nhà đẹp quận 7", `
  + `"đoạn nói về phòng khách chèn cảnh phòng khách", "bỏ cảnh bếp", "cắt khoảng lặng", "hoàn tác".`;

/** Bỏ dấu, chữ thường; độ dài giữ nguyên để đối chiếu vị trí với câu gốc. */
export const fold = (text: string) => [...text.normalize("NFC")].map((c) => { const b = c.normalize("NFD")[0].toLowerCase(); return b === "đ" ? "d" : b.length === 1 ? b : c; }).join("");

const SCENES: [Label, string][] = [["living", "phong khach|sofa"], ["kitchen", "(?:nha |phong |khu )?bep|phong an|ban an"], ["bedroom", "phong ngu"], ["bathroom", "phong tam|nha tam|nha ve sinh|phong ve sinh|toilet|wc"], ["stairs", "cau thang"], ["balcony", "ban cong"], ["rooftop", "san thuong"], ["yard", "san vuon|san sau|ho boi|khu vuon"], ["facade", "mat tien|ben ngoai nha|truoc nha"], ["street", "hem|con duong|duong truoc nha|ngo\\b"], ["area", "tien ich|khu vuc xung quanh|xung quanh|flycam|toan canh khu"]];
const COLORS: [Color, string][] = [["green", "xanh la(?: cay)?|xanh luc"], ["blue", "xanh duong|xanh nuoc bien|xanh da troi|xanh bien|xanh lam"], ["white", "trang"], ["black", "den"], ["red", "do"], ["orange", "cam"], ["yellow", "vang(?: gold)?"], ["purple", "tim"], ["pink", "hong"]];
const ACCENTED: Partial<Record<Color, string>> = {"white": "trắng", "black": "đen", "red": "đỏ", "orange": "cam", "yellow": "vàng", "purple": "tím", "pink": "hồng"};
const KINDS: [Kind, string][] = [["cut", "cat thang|cat cung|cat thuong|don gian|binh thuong"], ["blur", "nhoe|lia|blur|mo nhoe"], ["flash", "chop|flash|sang trang"], ["fade_black", "toi dan|den dan|mo dan|fade"]];
const ME = "(?:toi|minh|em|anh|chi|nguoi dan|nguoi noi)", NUMBER = "(\\d+(?:[.,:]\\d+)?)";
const SELECTED = "\\b(?:chu|doan|cum|canh|hinh|cau|cai|cho|dong)(?: chu| hinh)? (?:nay|do|dang chon)\\b";
const VERBS = "doi|sua|xoa|bo|cat|them|chen|cho|lam|dua|tang|giam|phong|thu|xuat|xem|hien|thay|chuyen|dat|de|to|nho|mau|viet|in hoa|nam|len|xuong|khong|dung|giu|tranh|hoan tac|an|tat|nang|ha|keo|chinh";
const UNSUPPORTED: [string, string][] = [
  [
    "\\bnhac\\b(?! (?:toi|den|ve|lai))|am nhac|bai hat|hieu ung am thanh|\\bsfx\\b|tieng (?:whoosh|dong)",
    "Ứng dụng chưa có nhạc nền và hiệu ứng âm thanh, nên chưa chỉnh được. Video hiện chỉ có giọng gốc của bạn."
  ],
  [
    "giong (?:doc )?(?:ai|may|khac|nu|nam)\\b|long tieng|avatar|doi giong|thay giong",
    "Ứng dụng luôn giữ hình và giọng thật của người dẫn, không thay bằng giọng máy hay avatar."
  ],
  [
    "am luong|to tieng|nho tieng|tieng (?:to|nho)|giong (?:to|nho)",
    "Chưa chỉnh được âm lượng. Giọng của bạn đang được giữ nguyên như file gốc."
  ],
  [
    "tua nhanh|cham lai|toc do|slow|nhanh hon|\\bx2\\b",
    "Chưa đổi được tốc độ video. Muốn video ngắn hơn, bạn có thể nhắn \"cắt khoảng lặng\"."
  ],
  [
    "\\bfont\\b|phong chu|kieu chu khac",
    "Chat chưa đổi được font. Bạn đổi ở mục Kiểu chữ."
  ],
  [
    "bo loc|filter|sang hon|toi hon|do sang|chinh mau (?:video|hinh)|zoom",
    "Chưa chỉnh được màu sắc, độ sáng hay phóng to hình bằng chat."
  ],
  [
    "thong tin can nha|tu viet|viet giup|nghi giup|goi y (?:chu|noi dung)",
    "Tôi không tự viết thông tin nhà đất để tránh sai sự thật. Hãy nhắn đúng nội dung bạn muốn, ví dụ: đổi chữ mở đầu thành \"...\"."
  ]
];
const ANY_SCENE = SCENES.map(([, p]) => `(?:${p})`).join("|");

const find = (pattern: string | RegExp, t: string) => (typeof pattern === "string" ? new RegExp(pattern) : pattern).exec(t);
const has = (pattern: string | RegExp, t: string) => !!find(pattern, t);
const trim = (t: string, chars: string) => { let a = 0, b = t.length; while (a < b && chars.includes(t[a])) a++; while (b > a && chars.includes(t[b - 1])) b--; return t.slice(a, b); };
interface Clause { raw: string; text: string; quotes: string[] } // text: không dấu, đoạn trong ngoặc kép thay bằng §số§

/** onScreen: các chữ đang có trên hình. now: vị trí đang xem. */
export function understand(message: string, onScreen: string[], now: number, selected: boolean): Command[] {
  message = message.normalize("NFC").trim();
  const commands: Command[] = [], skipped: Clause[] = [], clauses = split(message), waiting = [...clauses].reverse();
  let complaint: Command | null = null;
  while (waiting.length) {
    const clause = waiting.pop()!, previous: Command | null = complaint ?? commands.at(-1) ?? null;
    let command: Command | null;
    try {
      command = parse(clause, onScreen, now, selected, previous);
    } catch (e) {
      if (!(e instanceof Forbidden)) throw e;
      skipped.push(clause);
      continue;
    }
    complaint = null;
    if (command?.do === "delete_text" && waiting.length && has(/khong (?:thich|muon)/, clause.text)) complaint = command; // vế sau mới là việc cần làm
    else if (command) {
      if (command === previous || JSON.stringify(command) === JSON.stringify(previous)) continue;
      if (previous?.do === "style_text" && command.do === "style_text" && previous.where === command.where) commands[commands.length - 1] = { ...previous, ...command };
      else commands.push(command);
    } else if (has(/che mat|giu nguyen|giu lai|khong (?:mat|doi)|cam on|nha$|^(?:nhe|nha|di|a|ok|giup (?:toi|minh)|nghe ro.*|cho nhanh)$/, clause.text)) skipped.push(clause);
    else if (waiting.length) waiting.push(join(clause, waiting.pop()!)); // vế này mới nêu bối cảnh, việc cần làm nằm ở vế sau
    else throw new NotUnderstood(help(trim(clause.raw, " ,.")));
  }
  if (!commands.length) {
    if (skipped.some((c) => c.text.includes("che mat"))) return [{ do: "like_sample", where: placeOf(clauses[0], onScreen) ?? "all" }];
    throw new NotUnderstood(help(message));
  }
  return commands;
}

function split(message: string): Clause[] {
  const quotes: string[] = [];
  let text = message.replace(/"([^"]+)"|“([^”]+)”|(?<![\p{L}\p{N}])'([^']+)'(?![\p{L}\p{N}])|‘([^’]+)’|«([^»]+)»/gu, (_, ...g: string[]) => {
    quotes.push(g.slice(0, 5).find((x) => x !== undefined)!.trim());
    return ` §${quotes.length - 1}§ `;
  });
  let folded = fold(text);
  // "thành: nội dung" không có ngoặc: lấy tới hết câu hoặc tới "rồi ...". "Thạnh" bỏ dấu trùng với "thành" nên phải che đi trước khi tìm.
  const masked = [...text.toLowerCase().replace(/th[ạáãả]nh/g, "-----")].map((c, i) => (c === "-" ? c : folded[i])).join("");
  const m = find(/\b(?:chu|cau|dong|tieu de|noi dung|phu de)\b.*?(?:\bthanh(?: la)?|\bla(?=\s*:)|(?<=\w):)\s*:?\s*/, masked);
  const end = m ? m.index + m[0].length : 0;
  if (m && !folded.slice(end).includes("§")) {
    const rest = folded.slice(end), stop = find(`[,.;]?\\s+(?:roi|sau do)\\s+(?=${VERBS})`, rest);
    const content = trim(text.slice(end, end + (stop ? stop.index : rest.length)), " .,"), plain = fold(content);
    const styled = has(`^(?:(?:mau )?(?:${[...COLORS, ...KINDS].map(([, p]) => p).join("|")})(?: (?:di|nha|nhe|het|dam|nhat))*|(?:chu |viet |in )?(?:hoa|thuong)(?: het)?)$`, plain);
    if (content && !styled && !plain.startsWith("mau ")) {
      quotes.push(content);
      text = `${text.slice(0, end)} §${quotes.length - 1}§ ${stop ? text.slice(end + stop.index) : ""}`;
      folded = fold(text);
    }
  }
  const pattern = new RegExp(`\\s*(?:[,.;\\n]+\\s*|\\s)(?:roi|sau do|xong)(?: thi)? (?=${VERBS})|[;\\n]+|\\.(?=\\s|$)|,\\s*(?:nhung |va |ma |dong thoi )?(?=(?:${VERBS})\\b)`
    + `|\\s(?:va|nhung|dong thoi)(?: la)? (?=(?:${VERBS})\\b)`, "g");
  const cuts: [number, number][] = [];
  let at = 0;
  for (const c of folded.matchAll(pattern)) { cuts.push([at, c.index]); at = c.index + c[0].length; }
  cuts.push([at, text.length]);
  const parts: Clause[] = [];
  for (const [a, b] of cuts) {
    if (!trim(folded.slice(a, b), " ,.")) continue;
    const raw = text.slice(a, b).replace(/ ?§(\d+)§ ?/g, (_, n) => ` "${quotes[+n]}" `).trim();
    let part: Clause = { raw, text: trim(folded.slice(a, b).split(/\s+/).filter(Boolean).join(" "), " ,.!"), quotes };
    // "mấy cái chuyển cảnh nhòe quá, bỏ đi" là một ý
    if (parts.length && has(/^(?:bo|xoa|tat|go|cat)(?: het)?(?: (?:di|nha|nhe|giup|minh|toi|luon))*$/, part.text)) part = join(parts.pop()!, part);
    parts.push(part);
  }
  return parts;
}
const join = (a: Clause, b: Clause): Clause => ({ raw: `${a.raw}, ${b.raw}`, text: `${a.text} ${b.text}`, quotes: a.quotes });

function sceneIn(text: string): Label | null {
  const found = SCENES.flatMap(([label, p]) => { const m = find(`\\b(?:${p})\\b`, text); return m ? [{ at: m.index, label }] : []; });
  return found.sort((a, b) => a.at - b.at || (a.label < b.label ? -1 : 1))[0]?.label ?? null;
}
const seconds = (v: string) => (v.includes(":") ? +v.split(":")[0] * 60 + +v.split(":")[1] : +v.replace(",", "."));

function timeIn(t: string): string | null {
  let m = find(`(?:tu )?(?:giay |luc )?(?:thu )?${NUMBER}\\s*(?:giay|s)?\\s*(?:den|toi|-|cho den|cho toi)\\s*(?:giay )?(?:thu )?${NUMBER}`, t);
  if (m && has(/giay|:|\d ?s\b/, m[0])) {
    const [a, b] = [seconds(m[1]), seconds(m[2])].sort((x, y) => x - y);
    return b > a ? `time:${a}-${b}` : `time:${a}`;
  }
  m = find(`giay (?:thu )?${NUMBER}|(?:luc|tai|phut)\\s+(?:thu )?${NUMBER}(?:\\s*(?:giay|s)\\b)?|(\\d+:\\d\\d)`, t);
  if (m) return `time:${seconds(m[1] ?? m[2] ?? m[3])}`;
  m = find(`${NUMBER} giay (dau|cuoi)`, t);
  return m?.[2] === "dau" ? `time:0-${seconds(m[1])}` : null;
}

function placeOf(clause: Clause, onScreen: string[], texts = true): string | null {
  const t = clause.text, time = timeIn(t);
  if (time) return time;
  if (has(SELECTED, t)) return "selected";
  if (texts && has(/\btu (?:khoa|nhan)\b|chu nhan\b/, t)) return "keyword";
  if (texts) {
    const m = find(/(?:chu|cum|tu|cau|dong|phu de)(?: co)?(?: chu)? §(\d+)§/, t);
    if (m) return `text:${clause.quotes[+m[1]]}`;
    if (has(/\bchu (?:lon|to|bu)\b(?! (?:len|hon|ra|qua|nua|them|gap|thanh|chut|bang))|(?:sau|dang sau|phia sau) (?:lung|nguoi)|tieu de/, t)) return "title";
  }
  if (has(/mo dau|dau tien|(?:doan|luc|chu|cau|phan|khuc|ngay|dong|hinh|canh) dau\b|dau (?:video|clip|phim)|\bhook\b/, t)) return "first";
  if (has(/(?:doan|luc|chu|cau|phan|khuc|dong|o|hinh|canh) (?:cuoi|ket)\b|ket thuc|cuoi (?:cung|video|clip|phim)|doan ket/, t)) return "last";
  if (has(/(?:doan|phan|khuc|o) giua(?! (?:man|khung|hinh))|giua (?:video|clip)/, t)) return "middle";
  if (texts) {
    if (has(/phu de|\bsub\b|chu (?:chay|ben duoi|phia duoi)\b/, t)) return "caption";
    // Chữ đang có trên hình được nhắc nguyên văn: "chữ bình thạnh", "chữ sổ hồng".
    const m = find(/\b(?:chu|cum|tu|dong) (.+)/, t);
    if (m) {
      const tokens = m[1].match(/[\w.,]+/g) ?? [], screens = onScreen.map((s) => ` ${(fold(s).match(/[\w.,]+/g) ?? []).join(" ")} `);
      for (let n = Math.min(6, tokens.length); n > 0; n--) {
        const phrase = tokens.slice(0, n).join(" ");
        if (has(/^(?:gia(?: ban| tien)?|mau|to|lon|nho|len|xuong|nay|do|cho|trong|thanh|sang|hoa|thuong|o|cua|bi|hoi|dang|nam|ra|chay)$/, phrase)) continue;
        if (!screens.some((s) => s.includes(` ${phrase} `))) continue;
        const raw = find(tokens.slice(0, n).map((x) => x.replace(/\./g, "\\.")).join("\\s+"), fold(clause.raw));
        return `text:${raw ? clause.raw.slice(raw.index, raw.index + raw[0].length) : phrase}`;
      }
    }
  }
  if (has(/(?<!danh )\bgia\b(?! tri| dinh| vi| nhu)/, t)) return "price";
  if (has(/phap ly|so hong|so do\b/, t)) return "legal";
  if (has(/lien he|keu goi/, t)) return "contact";
  if (has(/tat ca|toan bo|ca video|\bhet\b|\bmoi\b|\bcac\b|\bnhung\b|\bmay\b|ca clip|xuyen suot/, t)) return "all";
  return null;
}

function styleOf(clause: Clause): Partial<Command> {
  const t = clause.text, raw = clause.raw.normalize("NFC").toLowerCase(), look: Partial<Command> = {};
  for (const [name, p] of COLORS) {
    // Chữ có dấu thì phải đúng dấu, tránh nhầm "đó" với "đỏ".
    const accent = ACCENTED[name], named = has(`mau(?: chu)?(?: (?:sang|thanh|la|qua))? (?:${p})\\b`, t);
    if (named || (has(`(?:sang|thanh|cho|to|doi) (?:${p})\\b`, t) && (!accent || new RegExp(`(?<!\\p{L})${accent}(?!\\p{L})`, "u").test(raw)))) { look.color = name; break; }
  }
  const percent = find(/(\d+)\s*(?:%|phan tram)/, t);
  const smaller = has(/nho (?:lai|hon|bot|xuong|di|thoi)|thu nho|giam (?:co|kich|size)|(?:to|lon) (?:qua|the)\b|(?:be|be be) (?:lai|hon)|hoi (?:to|lon)/, t);
  const bigger = has(/\b(?:to|lon|bu) (?:len|hon|ra|nua|chut|them)|phong (?:to|lon)|tang (?:co|kich|size|len)|(?:hoi|bi|qua) (?:nho|be)|(?:nho|be) (?:qua|xiu|the)|kho (?:doc|nhin)/, t);
  if (percent) {
    const less = smaller || t.includes("giam");
    if (has(/(?:con|bang|thanh)\s*\d+\s*(?:%|phan tram)/, t)) look.size = +percent[1];
    else if (less || bigger || t.includes("tang")) look.size = less && !has(/tang|to len/, t) ? 100 - +percent[1] : 100 + +percent[1];
  } else if (has(/gap doi|to gap 2/, t)) look.size = 200;
  else if (has(/(?:con|bang|giam|nho).*mot nua/, t)) look.size = 50;
  else if (smaller) look.size = "smaller";
  else if (bigger) look.size = "bigger";
  if (has(/len (?:tren cung|dau|tren dau|phia tren|sat tren)|tren cung|o (?:phia )?tren\b/, t)) look.position = "top";
  else if (has(/xuong (?:duoi cung|duoi|phia duoi|day)|duoi cung|o (?:ben |phia )?duoi\b/, t) && !t.includes("xuong duoi mot chut")) look.position = "bottom";
  else if (has(/(?:ra|vao|o|nam) (?:chinh )?giua(?: man| khung| hinh|$)|giua (?:man|khung|hinh)/, t)) look.position = "middle";
  else if (has(/len cao|len tren|cao (?:hon|len)|nang .*len|nhich len|day len|dich len/, t)) look.position = "up";
  else if (has(/thap (?:hon|xuong)|ha .*xuong|nhich xuong|dich xuong|day xuong|xuong (?:mot |chut|ti)|xuong duoi mot chut/, t)) look.position = "down";
  if (has(/(?:ra |len |nam |phia |dang )?truoc (?:nguoi|mat|lung|minh|toi)|(?:dua|cho|de|chuyen)\b.*\b(?:ra|len|phia) truoc/, t)) look.layer = "front";
  else if (has(/(?:ra|nam|xuong|vao|de|dat|cho|o) (?:o )?(?:phia |dang )?sau (?:lung|nguoi)/, t) && !has(/khong|dung|\bbo\b|xoa/, t)) look.layer = "behind";
  if (has(/(?:viet|in|chu) hoa/, t)) look.case = has(/(?:bo|khong|dung) (?:viet|in|chu) hoa/, t) ? "normal" : "upper";
  else if (has(/(?:viet|chu) thuong/, t)) look.case = "normal";
  return look;
}
const any = (look: Partial<Command>) => Object.keys(look).length > 0;

function parse(clause: Clause, onScreen: string[], now: number, selected: boolean, previous: Command | null): Command | null {
  const t = clause.text;
  // "Dùng cảnh bếp" và "đừng ..." viết không dấu giống nhau, nên chỉ coi là cấm khi theo sau là động từ.
  if (has(/\b(?:khong|dung|chua|khoi)(?: (?:can|nen|co|phai|duoc|bao gio))? (?:cat|xoa|bo|doi|sua|them|chen|thay|xuat|tat|cho|de|lam|hoan tac)\b/, t)) throw new Forbidden();
  const remove = has(/\b(?:bo|xoa|tat|an|go|loai|khong (?:can|muon|thich|lay|dung))\b/, t);
  if (previous && ((previous.do === "show_presenter" && has(`^(?:de|cho|chi|con)\\b.*${ME}\\b`, t))
    || (previous.do === "show_scene" && has(/^(?:chen|them|cho|gan)(?: no)? (?:vo|vao)\b/, t)))) return previous; // nhắc lại cùng một ý
  if (has(/hoan tac|\bundo\b|quay (?:lai|ve) (?:nhu (?:cu|truoc)|buoc truoc|ban truoc)|(?:tra|de) (?:lai |ve )?nhu (?:cu|truoc|ban dau)|bo (?:thao tac|buoc|thay doi) (?:vua|do)/, t)) return { do: "undo", where: "all" };
  if (has(/\bredo\b|lam lai (?:buoc|thao tac|cai|thay doi)|^lam lai$/, t)) return { do: "redo", where: "all" };
  const quoted = [...t.matchAll(/§(\d+)§/g)].map((m) => +m[1]);
  if (!quoted.length) for (const [p, answer] of UNSUPPORTED) if (has(p, t)) throw new NotUnderstood(answer);
  if (has(/xem (?:thu|truoc|nhanh|lai)|preview/, t)) return { do: "preview", where: "all" };
  if (has(/\bxuat\b(?! hien)|\brender\b|tai video ve|tai ve/, t)) return { do: "export", where: "all" };
  if (has(/khoang lang|im lang|cho lang|doan lang|khoang trong|cho (?:nghi|ngung|dung)|khoang nghi|im re/, t)) {
    if (has(/khong cat|dung cat|giu/, t) && !has(/\bcat\b.*(?:khoang|im|lang)/, t)) return null;
    return { do: "cut_silence", where: placeOf(clause, onScreen, false) ?? "all" };
  }
  const aboutText = has(/\b(?:chu|phu de|tieu de|dong|tu khoa|cum tu|cau chu|\bsub\b|text)\b/, t);
  if (has(/giong (?:nhu |voi |het )?(?:video )?mau|nhu (?:video )?mau\b|theo (?:video )?mau\b|kieu (?:cua )?(?:video )?mau/, t)) return { do: "like_sample", where: placeOf(clause, onScreen) ?? "all" };

  let kind = KINDS.find(([, p]) => has(`\\b(?:${p})\\b`, t))?.[0];
  if (has(/chuyen canh|transition|(?:hieu ung|kieu) (?:lia|nhoe|chop|toi|mo|fade|flash)|cat thang/, t) && !aboutText) {
    if (remove) kind = "cut";
    if (!kind) throw new NotUnderstood("Bạn muốn chuyển cảnh kiểu nào: cắt thẳng hay lia nhòe?");
    return { do: "transition", kind, where: placeOf(clause, onScreen, false) ?? "all" };
  }
  if (quoted.length || aboutText) {
    const command = textCommand(clause, onScreen, now, selected, remove, quoted);
    if (command) return command;
  }
  const where = placeOf(clause, onScreen, false), spot = where === "all" ? null : where;
  if (has(/\b(?:cat|xoa|bo)\b/, t) && where?.startsWith("time:") && where.includes("-") && !has(/\bcanh\b|\bhinh\b/, t)) return { do: "cut_range", where };

  if (has(/\b(?:truoc|sau) (?:doan|canh|khi|luc|phan)\b/, t)) throw new NotUnderstood('Hãy nói rõ vị trí bằng giây, ví dụ: "chèn cảnh ban công ở giây 12".');
  if (remove && has(/\b(?:canh|hinh)\b/, t) && where?.startsWith("time:") && !has(ANY_SCENE, t)) return { do: "show_presenter", where };
  const about = find(`(?:noi|nhac|ke|gioi thieu|dan)(?: chuyen)?(?: (?:ve|toi|den|qua))? (?:cai |khu )?(${ANY_SCENE})`, t);
  const rest = about ? `${t.slice(0, about.index)} | ${t.slice(about.index + about[0].length)}` : t;
  const shown = [...rest.matchAll(new RegExp(`(?:canh|hinh|clip|video|doan phim|hinh anh|xem|quay|hien|chen|thay)(?: (?:cua|cai|quay|ra|bang|vao|anh))* (${ANY_SCENE})`, "g"))];
  const scene = shown.length ? sceneIn(shown.at(-1)![1]) : null, told = about && sceneIn(about[1]);
  let spoken = told ? `scene:${told}` : null;
  if (told && has(/khong (?:thay|co|hien)|thieu/, rest)) return { do: "show_scene", scene: told, where: spoken! };
  if (scene && remove && !has(/\bthay\b|\bchen\b|\bthem\b/, t)) return { do: "show_presenter", where: spoken ?? spot ?? `scene:${scene}` };
  if (scene && has(/chen|them|\bcho\b|hien|thay|doi|dung|dat|\bde\b|chieu|lay|gan|bang/, t)) {
    if (shown.length > 1 && has(/thay|doi/, t) && !spoken) spoken = `scene:${sceneIn(shown[0][1])}`;
    return { do: "show_scene", scene, where: spoken ?? spot ?? `scene:${scene}` };
  }
  if (has(`(?:hien|thay|cho|chen|de|chieu|dung)(?: \\w+){0,3} (?:mat |hinh |canh |lai )?${ME}\\b|${ME} (?:xuat hien|hien|len hinh)|(?:mat|hinh|canh) ${ME}\\b|xuat hien lai`, t) && !t.includes("che mat")) {
    if (spoken ?? where) return { do: "show_presenter", where: (spoken ?? where)! };
    throw new NotUnderstood('Bạn muốn người dẫn hiện ở đoạn nào? Ví dụ: "cho tôi xuất hiện ở đoạn cuối" hoặc "ở giây 12".');
  }
  // Vế nối tiếp: "... màu cam và to lên"
  const look = styleOf(clause);
  if (any(look) && previous && ["style_text", "like_sample", "set_text", "add_text", "delete_text"].includes(previous.do) && !where)
    return { do: "style_text", where: previous.do !== "set_text" || ["first", "last", "selected"].includes(previous.where) ? previous.where : `text:${previous.text}`, ...look };
  if (any(look) && (where === "price" || (selected && (!where || where === "selected")) || (look.color && where))) return { do: "style_text", where: where ?? "selected", ...look };
  return null;
}

function textCommand(clause: Clause, onScreen: string[], now: number, selected: boolean, remove: boolean, quoted: number[]): Command | null {
  const t = clause.text, look = styleOf(clause);
  let aim = t;
  if (look.layer === "behind") aim = t.replace(/(?:ra |nam |vao |o |phia |dang )*sau (?:lung|nguoi)(?: \w+)?/g, " "); // nơi cần đưa tới, không phải chữ cần tìm
  const adding = quoted.length > 0 && has(/\b(?:them|chen|gan|dat)\b/, t) && !has(/\bthanh\b/, t);
  if (adding) aim = t.replace(/§\d+§/g, " ");
  let where = placeOf({ ...clause, text: aim.split(/\s+/).filter(Boolean).join(" ") }, onScreen);
  if (!quoted.length && has(/\bva\b/, t) && (any(look) || remove)) throw new NotUnderstood("Bạn nhắc tới nhiều chỗ chữ trong một ý. Hãy nhắn từng chỗ một để tôi không sửa nhầm.");
  if (adding) return { do: "add_text", where: where && !["all", "title", "caption", "price", "legal", "contact"].includes(where) && !where.startsWith("text:") ? where : `time:${now.toFixed(2)}`, text: clause.quotes[quoted.at(-1)!], ...(has(/sau (?:lung|nguoi)/, t) && { layer: "behind" as const }) };
  if (quoted.length && !remove && has(/\b(?:doi|sua|thay|chinh|ghi|viet|de)\b|\bthanh\b|§ ?:|: ?§/, t)) {
    const content = clause.quotes[quoted.at(-1)!];
    if (quoted.length > 1) where = `text:${clause.quotes[quoted[0]]}`;
    else if (where?.startsWith("text:") && fold(where.slice(5)).trim() === fold(content).trim()) where = null;
    if (!where || where === "all") {
      if (!selected) throw new NotUnderstood('Bạn muốn đổi chữ nào? Hãy bấm vào hình của câu đó, hoặc nói rõ: "chữ mở đầu", "chữ cuối", "chữ phòng khách".');
      where = "selected";
    }
    return { do: "set_text", where, text: content };
  }
  if (has(/\b(?:them|chen)\b.*\bchu\b/, t) && !quoted.length) throw new NotUnderstood('Bạn muốn thêm chữ gì? Hãy đặt trong ngoặc kép, ví dụ: thêm chữ "Hẻm xe hơi" ở giây 8.');
  if (any(look) && !(remove && look.layer === "behind" && Object.keys(look).length === 1)) {
    if (!where || (where === "legal" && !has(/phap ly|so (?:hong|do)/, t))) where = "all";
    return { do: "style_text", where, ...look };
  }
  if (remove || has(/\bcat\b/, t)) {
    if (quoted.length && !where?.startsWith("text:")) where = `text:${clause.quotes[quoted[0]]}`;
    const label = sceneIn(t);
    if (label && (!where || where === "all")) where = `scene:${label}`;
    if (!where) {
      if (!has(/(?:bo|xoa|tat)(?: het| di)? (?:chu|phu de)(?: (?:di|het|nha|nhe))*$/, t)) return null;
      where = "all";
    }
    return { do: "delete_text", where };
  }
  return null;
}
