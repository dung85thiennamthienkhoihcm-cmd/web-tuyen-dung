/** Ghép từng câu với cảnh nhà. Cùng quy tắc với backend/app/matching.py: nhắc nơi nào thì chỉ dùng cảnh nơi đó, thiếu thì giữ người dẫn. */
import type { Word } from "./speech.ts";

export const LABELS = {
  facade: "Mặt tiền", living: "Phòng khách", kitchen: "Bếp", bedroom: "Phòng ngủ", bathroom: "Phòng tắm", stairs: "Cầu thang",
  balcony: "Ban công", rooftop: "Sân thượng", yard: "Sân vườn", street: "Đường, hẻm", area: "Khu vực, tiện ích", other: "Khác",
};
export type Label = keyof typeof LABELS;
export interface Scene { id: string; clip: string; start: number; end: number; label: Label; sure: boolean; quality: number; thumb: string }
export interface Phrase { id: string; words: Word[] }
export interface Shot { source: string; scene?: string; start: number; end: number; from: number } // source: "presenter" hoặc id clip
export interface Row { id: string; start: number; end: number; reason: string; shots: Shot[] }

const NEAR: Partial<Record<string, Label[]>> = { facade: ["facade", "street"], street: ["street", "facade"], area: ["area", "street"] };
const PATTERNS: [string, RegExp][] = ([
  ["contact", "liên hệ|gọi (?:ngay|cho|điện)|nhắn tin|inbox|bình luận|để lại (?:số|bình luận)|theo dõi|follow|hotline|zalo"],
  ["price", "(?<!đánh )giá(?! trị| đình| như)|\\d+ ?(?:tỷ|tỉ|triệu)|(?:tỷ|tỉ) \\S+|thương lượng|trả góp|vay ngân hàng"],
  ["legal", "pháp lý|sổ (?:hồng|đỏ|riêng)|công chứng|hoàn công|sang tên"],
  ["living", "phòng khách|sofa|gian khách"],
  ["kitchen", "(?:khu |nhà |phòng )?bếp|phòng ăn|bàn ăn|bàn đảo"],
  ["bedroom", "phòng ngủ|phòng master|giường"],
  ["bathroom", "phòng tắm|nhà tắm|nhà vệ sinh|phòng vệ sinh|toilet|wc|bồn tắm"],
  ["stairs", "cầu thang|thang máy|giếng trời"],
  ["balcony", "ban công|lô gia|logia"],
  ["rooftop", "sân thượng|tầng thượng|sân phơi"],
  ["yard", "sân vườn|sân sau|sân trước|khu vườn|hồ bơi|tiểu cảnh"],
  ["facade", "mặt tiền|mặt phố|bên ngoài nhà|bề ngang|ngang \\d+"],
  ["street", "hẻm(?: xe hơi)?|ngõ|con đường|đường trước nhà|đường nhựa|xe hơi|ô tô|oto|lộ giới"],
  ["area", "tiện ích|(?:gần|sát|kế|cạnh|cách) (?:\\S+ ){0,3}(?:chợ|trường|bệnh viện|siêu thị|công viên|trung tâm|sân bay|metro)|khu dân cư|an ninh|vị trí|khu vực"],
] as const).map(([topic, words]) => [topic, new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "gu")]);
const isPlace = (topic: string): topic is Label => topic in LABELS;

interface Hit { topic: string; at: number; end: number } // vị trí từ
function hits(words: Word[]): Hit[] {
  const starts: number[] = [];
  let line = "";
  for (const w of words) { starts.push(line.length); line += w.text.normalize("NFC").toLowerCase() + " "; }
  const word = (char: number) => starts.findLastIndex((s) => s <= char);
  return PATTERNS.flatMap(([topic, p]) => [...line.matchAll(p)].map((m) => ({ topic, at: word(m.index), end: word(m.index + m[0].length - 1) + 1 })))
    .sort((a, b) => a.at - b.at || b.end - a.end);
}

export const topics = (words: Word[]) => hits(words).map((h) => h.topic);

/** Bộ nghe không cho dấu câu, nên một hơi nói có thể nhắc nhiều nơi: tách ra ở chỗ chuyển ý. */
export function phrases(sentences: Word[][]): Phrase[] {
  const out: Word[][] = [];
  for (const words of sentences) {
    let from = 0, last: Hit | null = null;
    for (const hit of hits(words)) {
      if (last && hit.at < last.end) continue;
      if (last && hit.topic !== last.topic) {
        // Lùi tối đa 3 từ dẫn vào ("trước nhà là hẻm"), nhưng không lấn vào ý trước.
        const cut = Math.max(last.end, hit.at - 3);
        if (words[cut].start - words[from].start >= 1 && words.at(-1)!.end - words[cut].start >= 1) { out.push(words.slice(from, cut)); from = cut; }
      }
      last = hit;
    }
    out.push(words.slice(from));
  }
  return out.filter((w) => w.length).map((w, i) => ({ id: `p${i}`, words: accent(w) }));
}

function accent(words: Word[]): Word[] {
  const hot = new Set<number>();
  for (const h of hits(words)) for (let i = h.at; i < h.end; i++) hot.add(i);
  return words.map((w, i) => ({ text: w.text, start: w.start, end: w.end, ...(hot.has(i) && { hot: true }), ...(w.look && { look: w.look }) }));
}

/** Sửa chữ: giữ mốc thời gian nếu số từ không đổi, không thì chia lại trong cùng khoảng. */
export function rewrite(phrase: Phrase, text: string): Phrase {
  const fresh = text.trim().split(/\s+/).filter(Boolean), old = phrase.words;
  if (!fresh.length) return phrase;
  const start = old[0].start, span = old.at(-1)!.end - start;
  const looks = old.map((w) => JSON.stringify(w.look)), shared = looks.every((l) => l === looks[0]) && !old[0].look?.hidden ? old[0].look : undefined; // câu chỉnh đều thì giữ kiểu
  const words = fresh.map((t, i) => fresh.length === old.length ? { ...old[i], text: t }
    : { text: t, start: start + (span * i) / fresh.length, end: start + (span * (i + 1)) / fresh.length, look: shared });
  return { id: phrase.id, words: accent(words) };
}

const WHY: Record<string, string> = { hook: "Mở đầu bằng người dẫn", price: "Nói về giá, giữ người dẫn", legal: "Nói về pháp lý, giữ người dẫn",
  contact: "Lời kêu gọi, giữ người dẫn", closing: "Kết thúc bằng người dẫn", talk: "Không nhắc nơi nào trong nhà" };
const SHORTEST = 1;

/** choices: id câu → "presenter" hoặc id cảnh. */
export function plan(list: Phrase[], scenes: Scene[], choices: Record<string, string>, duration: number): Row[] {
  const used = new Map<string, number>(); // đã dùng tới đâu trong mỗi cảnh, để không lặp hình
  const byId = new Map(scenes.map((s) => [s.id, s])), reserved = new Set(Object.values(choices));
  const person = (start: number, end: number): Shot => ({ source: "presenter", start, end, from: start });
  const left = (s: Scene) => s.end - (used.get(s.id) ?? s.start);

  function cover(start: number, end: number, from: Scene[], fresh = false): Shot[] {
    const shots: Shot[] = [];
    let at = start;
    for (const s of from) {
      const begin = fresh ? s.start : used.get(s.id) ?? s.start;
      let length = Math.min(end - at, s.end - begin);
      const rest = end - at - length;
      if (rest > 0 && rest < SHORTEST && length - (SHORTEST - rest) >= SHORTEST) length -= SHORTEST - rest; // chừa đủ một giây cho đoạn sau
      shots.push({ source: s.clip, scene: s.id, start: at, end: at + length, from: begin });
      used.set(s.id, begin + length);
      at += length;
      if (end - at < 0.05) break;
    }
    if (end - at >= 0.05) shots.push(person(at, end));
    else shots.at(-1)!.end = end;
    return shots;
  }
  return list.map((phrase, i) => {
    const start = i ? phrase.words[0].start : 0, end = list[i + 1]?.words[0].start ?? duration;
    const found = hits(phrase.words), firm = PATTERNS.map(([t]) => t).find((t) => !isPlace(t) && found.some((h) => h.topic === t));
    let topic = firm ?? found[0]?.topic ?? "talk";
    if (!firm && i === 0) topic = "hook";
    else if (!firm && i === list.length - 1) topic = "closing";
    const row = (reason: string, shots = [person(start, end)]): Row => ({ id: phrase.id, start, end, reason, shots });
    const chosen = byId.get(choices[phrase.id]);
    if (choices[phrase.id] === "presenter") return row("Bạn chọn người dẫn");
    if (chosen) return row("Bạn chọn cảnh này", cover(start, end, [chosen], true));
    if (!isPlace(topic)) return row(WHY[topic]);
    const labels: Label[] = NEAR[topic] ?? [topic];
    let usable = scenes.filter((s) => labels.includes(s.label) && left(s) >= (s.sure ? 0.6 : SHORTEST)); // cảnh đúng dù ngắn vẫn hơn cảnh đoán mò
    if (usable.some((s) => s.sure)) usable = usable.filter((s) => s.sure); // chưa chắc chỉ dùng khi không còn gì khác
    usable.sort((a, b) => labels.indexOf(a.label) - labels.indexOf(b.label) || +reserved.has(a.id) - +reserved.has(b.id) || +used.has(a.id) - +used.has(b.id) || b.quality - a.quality);
    const name = LABELS[topic].toLowerCase();
    if (!usable.length) return row(`Nhắc tới ${name} nhưng chưa có cảnh phù hợp`);
    return row(`Nhắc tới ${name}${usable[0].sure ? "" : ". Máy đoán cảnh chưa chắc, nên kiểm tra"}`, cover(start, end, usable));
  });
}
