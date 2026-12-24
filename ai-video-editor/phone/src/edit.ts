/** Trạng thái chỉnh sửa, cách dựng ra dòng thời gian, và việc thực hiện từng lệnh nhắn. Không đụng tới trình duyệt để kiểm thử được. */
import { fold, NotUnderstood, type Color, type Command } from "./chat.ts";
import { LABELS, plan, rewrite, topics, type Phrase, type Row, type Scene } from "./plan.ts";
import type { WordLook, Word } from "./speech.ts";
import { arrange, STYLES, type Face, type Line, type Style, type StyleName } from "./style.ts";

export interface Look { style: StyleName; color: string; move: number; main?: string; size?: number; upper?: boolean; whip?: number } // color: màu từ khóa, rỗng là theo kiểu
export type Range = [number, number];
export interface Project { phrases: Phrase[]; choices: Record<string, string>; look: Look; cuts: Range[] } // mốc thời gian đều theo clip người dẫn gốc
export interface Span { start: number; end: number; from: number } // khúc được giữ: từ start tới end trên video thành phẩm, lấy từ giây from của clip gốc
export const EMPTY: Project = { phrases: [], choices: {}, look: { style: "m1", color: "", move: 0 }, cuts: [] };

// ---------- Cắt thời gian ----------

const snap = (t: number) => Math.round(t * 30) / 30;
export function spans(cuts: Range[], duration: number): Span[] {
  const out: Span[] = [];
  let at = 0, now = 0;
  const keep = (a: number, b: number) => { if (b - a > 0.02) { out.push({ start: now, end: now + b - a, from: a }); now += b - a; } };
  for (const [a, b] of [...cuts].sort((x, y) => x[0] - y[0])) { keep(at, Math.min(snap(a), duration)); at = Math.max(at, snap(b)); }
  keep(at, duration);
  return out;
}
export function toOutput(list: Span[], t: number): number {
  for (const s of list) { if (t < s.from) return s.start; if (t <= s.from + s.end - s.start) return s.start + t - s.from; }
  return list.at(-1)?.end ?? 0;
}
export function toSource(list: Span[], t: number): number {
  const s = list.find((x) => t < x.end) ?? list.at(-1)!;
  return s.from + Math.max(0, Math.min(t, s.end) - s.start);
}
const moved = (phrase: Phrase, to: (t: number) => number): Phrase => ({ ...phrase, words: phrase.words.map((w) => ({ ...w, start: to(w.start), end: to(w.end) })) });

export interface Built { spans: Span[]; duration: number; phrases: Phrase[]; rows: Row[]; shots: Row["shots"]; style: Style; lines: Line[] }
export function build(p: Project, scenes: Scene[], faces: Face[], length: number): Built {
  const kept = spans(p.cuts, length), duration = kept.at(-1)?.end ?? 0, out = p.phrases.map((x) => moved(x, (t) => toOutput(kept, t)));
  // Người dẫn phải lấy đúng khúc gốc để khớp khẩu hình; cảnh nhà thì chạy liền qua chỗ cắt.
  const rows = plan(out, scenes, p.choices, duration).map((row) => ({ ...row, shots: row.shots.flatMap((s) => s.source !== "presenter" ? [s]
    : kept.filter((k) => k.start < s.end - 0.001 && k.end > s.start + 0.001).map((k) => {
      const start = Math.max(s.start, k.start);
      return { ...s, start, end: Math.min(s.end, k.end), from: k.from + start - k.start };
    })) }));
  const base = STYLES[p.look.style] as Style, size = p.look.size ?? 1, upper = p.look.upper;
  const style: Style = { ...base, whip: p.look.whip ?? base.whip, words: Math.max(1, Math.round(base.words / Math.max(1, size))),
    main: { ...base.main, size: base.main.size * size, upper: upper ?? base.main.upper, color: p.look.main ?? base.main.color },
    accent: { ...base.accent, size: base.accent.size * size, upper: upper ?? base.accent.upper, color: p.look.color || base.accent.color } };
  const shots = rows.flatMap((r) => r.shots);
  return { spans: kept, duration, phrases: out, rows, shots, style, lines: arrange(out.map((x) => x.words), shots, faces, style, p.look.move) };
}

/** Sửa chữ của một câu; từ mới chia đều trên phần thời gian còn giữ. */
export function retype(p: Project, id: string, text: string, length: number): Project {
  const kept = spans(p.cuts, length);
  return { ...p, phrases: p.phrases.map((x) => (x.id === id ? moved(rewrite(moved(x, (t) => toOutput(kept, t)), text), (t) => toSource(kept, t)) : x)) };
}

// ---------- Lệnh nhắn ----------

const HEX: Record<Color, string> = { white: "#ffffff", black: "#111111", red: "#ff3b30", orange: "#ff9f0a", yellow: "#ffd60a", green: "#34c759", blue: "#3b82f6", purple: "#a855f7", pink: "#ff5fa2" };
const NAMES: Record<Color, string> = { white: "trắng", black: "đen", red: "đỏ", orange: "cam", yellow: "vàng", green: "xanh lá", blue: "xanh dương", purple: "tím", pink: "hồng" };
const seconds = (s: number) => `${s.toFixed(1).replace(".", ",")} giây`;
const quote = (words: Word[]) => { const t = words.map((w) => w.text).join(" "); return `"${t.length > 60 ? `${t.slice(0, 57)}...` : t}"`; };
const limit = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export interface Context { scenes: Scene[]; faces: Face[]; gaps: Range[]; length: number; at: number } // gaps: khoảng lặng cắt được; at: giây đang xem
interface Result { project: Project; reply: string }
interface Place { row: number; from: number; to: number } // các từ from..to-1 của câu row

/** Làm một lệnh. Không làm được thì báo lỗi, không sửa gì. */
export function apply(p: Project, c: Command, x: Context): Result {
  const now = build(p, x.scenes, x.faces, x.length);
  const label = (id?: string) => x.scenes.find((s) => s.id === id)?.label;

  function rowsAt(where: string): number[] {
    const all = now.rows.map((_, i) => i), [kind, value = ""] = where.split(/:(.*)/s);
    if (where === "first") return [0];
    if (where === "last") return [all.length - 1];
    if (where === "middle") return rowsAt(`time:${now.duration / 2}`);
    if (where === "selected") return rowsAt(`time:${x.at}`);
    if (kind === "time") {
      const [a, b] = value.split("-").map(Number);
      if (a >= now.duration) throw new NotUnderstood(`Video chỉ dài ${seconds(now.duration)}, không có giây ${a}.`);
      return all.filter((i) => (b === undefined ? now.rows[i].start <= a && now.rows[i].end > a : now.rows[i].start < b - 0.01 && now.rows[i].end > a + 0.01));
    }
    if (["price", "legal", "contact"].includes(where)) return all.filter((i) => topics(p.phrases[i].words).includes(where));
    if (kind === "scene") {
      const told = all.filter((i) => topics(p.phrases[i].words).includes(value));
      return told.length ? told : all.filter((i) => now.rows[i].shots.some((s) => label(s.scene) === value));
    }
    return all;
  }
  function find(where: string): Place[] {
    if (where === "title") throw new NotUnderstood("Bản điện thoại chưa có chữ lớn hay chữ sau lưng người, chỉ có chữ theo lời nói.");
    let found: Place[] = [];
    if (where === "keyword") found = p.phrases.flatMap((f, row) => f.words.flatMap((w, i) => (w.hot ? [{ row, from: i, to: i + 1 }] : [])));
    else if (where.startsWith("text:")) {
      const clean = (t: string) => t.normalize("NFC").toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
      const wanted = where.slice(5).split(/\s+/).map(clean).filter(Boolean);
      const search = (same: (a: string, b: string) => boolean) => p.phrases.flatMap((f, row) => f.words.flatMap((_, i) =>
        (wanted.length && wanted.every((w, k) => f.words[i + k] && same(clean(f.words[i + k].text), w)) ? [{ row, from: i, to: i + wanted.length }] : [])));
      found = search((a, b) => a === b);
      if (!found.length) found = search((a, b) => fold(a) === fold(b));
    } else found = rowsAt(where).map((row) => ({ row, from: 0, to: p.phrases[row].words.length }));
    if (!found.length) throw new NotUnderstood(where.startsWith("text:") ? `Không thấy chữ "${where.slice(5)}" trong video.` : "Không có câu nào khớp với chỗ bạn nói.");
    return found;
  }
  const restyle = (places: Place[], change: (look: WordLook) => WordLook): Phrase[] => p.phrases.map((f, row) => ({ ...f, words: f.words.map((w, i) =>
    (places.some((q) => q.row === row && i >= q.from && i < q.to) ? { ...w, look: change(w.look ?? {}) } : w)) }));
  const shown = (places: Place[]) => places.length > 1 ? `${places.length} chỗ` : quote(p.phrases[places[0].row].words.slice(places[0].from, places[0].to));
  const everything = c.where === "all" || c.where === "caption";

  switch (c.do) {
    case "set_text": {
      const places = find(c.where), text = c.text!.trim();
      if (!text) throw new NotUnderstood("Chữ mới đang trống.");
      if (!c.where.startsWith("text:")) {
        if (places.length > 1) throw new NotUnderstood(`Có ${places.length} câu khớp. Hãy bấm vào hình của đúng câu đó rồi nhắn "đổi chữ này thành ...".`);
        return { project: retype(p, p.phrases[places[0].row].id, text, x.length), reply: `Đã đổi chữ ${shown(places)} thành "${text}".` };
      }
      let project = p;
      for (const row of new Set(places.map((q) => q.row))) {
        const words = p.phrases[row].words, parts: string[] = [];
        for (let i = 0; i < words.length;) { const q = places.find((k) => k.row === row && k.from === i); parts.push(q ? text : words[i].text); i = q ? q.to : i + 1; }
        project = retype(project, p.phrases[row].id, parts.join(" "), x.length);
      }
      return { project, reply: `Đã đổi ${shown(places)} thành "${text}".` };
    }
    case "style_text": {
      if (c.layer === "behind") throw new NotUnderstood("Bản điện thoại chưa đưa được chữ ra sau lưng người.");
      const { color, size, position, case: letters } = c, done: string[] = [];
      if (color) done.push(`màu ${NAMES[color]}`);
      if (size) done.push(size === "bigger" ? "to hơn" : size === "smaller" ? "nhỏ hơn" : `cỡ ${size}%`);
      if (position) done.push({ top: "lên trên", middle: "ra giữa", bottom: "xuống dưới", up: "cao hơn", down: "thấp hơn" }[position]);
      if (letters) done.push(letters === "upper" ? "in hoa" : "chữ thường");
      if (!done.length) throw new NotUnderstood("Chữ trên bản điện thoại luôn nằm trước người.");
      const scale = (old: number) => limit(size === "bigger" ? old * 1.2 : size === "smaller" ? old / 1.2 : (size as number) / 100, 0.5, 2);
      const height = (old: number) => limit(position === "top" ? 0.15 : position === "middle" ? 0.5 : position === "bottom" ? 0.76 : old + (position === "up" ? -0.08 : 0.08), 0.12, 0.78);
      const base = STYLES[p.look.style], y = base.y + p.look.move;
      if (everything) {
        const look = { ...p.look, ...(color && { main: HEX[color] }), ...(size && { size: scale(p.look.size ?? 1) }), ...(letters && { upper: letters === "upper" }), ...(position && { move: height(y) - base.y }) };
        // Đổi cả video thì bỏ chỉnh riêng cùng loại, nếu không vài chữ sẽ không theo.
        const phrases = restyle(find("all"), (old) => ({ ...old, ...(color && { color: undefined }), ...(size && { size: undefined }), ...(letters && { upper: undefined }), ...(position && { y: undefined }) }));
        return { project: { ...p, look, phrases }, reply: `Đã chỉnh chữ cả video: ${done.join(", ")}.${color ? " Từ khóa giữ màu riêng." : ""}` };
      }
      const places = find(c.where);
      if (c.where === "keyword" && color && done.length === 1) return { project: { ...p, look: { ...p.look, color: HEX[color] } }, reply: `Đã đổi từ khóa sang màu ${NAMES[color]}.` };
      const phrases = restyle(places, (old) => ({ ...old, ...(color && { color: HEX[color] }), ...(size && { size: scale(old.size ?? 1) }), ...(letters && { upper: letters === "upper" }), ...(position && { y: height(old.y ?? y) }) }));
      return { project: { ...p, phrases }, reply: `Đã chỉnh ${shown(places)}: ${done.join(", ")}.` };
    }
    case "delete_text": {
      const places = find(c.where);
      return { project: { ...p, phrases: restyle(places, (old) => ({ ...old, hidden: true })) }, reply: `Đã bỏ chữ ${everything ? "của cả video" : shown(places)}. Lời nói vẫn giữ.` };
    }
    case "show_scene": case "show_presenter": {
      if (everything && c.do === "show_scene") throw new NotUnderstood("Bạn muốn chèn cảnh ở đoạn nào? Hãy nói theo giây hoặc theo lời.");
      const label1 = c.where.startsWith("scene:") ? c.where.slice(6) : "";
      let rows = c.do === "show_presenter" && label1 ? now.rows.flatMap((r, i) => (r.shots.some((s) => label(s.scene) === label1) ? [i] : [])) : rowsAt(c.where);
      if (!rows.length) throw new NotUnderstood(label1 ? `Không có đoạn nào nói tới hay đang chiếu ${LABELS[label1 as keyof typeof LABELS].toLowerCase()}.` : "Không có câu nào khớp với chỗ bạn nói.");
      const choices = { ...p.choices };
      if (c.do === "show_presenter") {
        for (const i of rows) choices[now.rows[i].id] = "presenter";
        return { project: { ...p, choices }, reply: rows.length === now.rows.length ? "Đã cho người dẫn hiện suốt video." : `Đã cho người dẫn hiện ở ${rows.length > 1 ? `${rows.length} câu` : `câu ${quote(p.phrases[rows[0]].words)}`}.` };
      }
      const name = LABELS[c.scene!].toLowerCase(), stock = x.scenes.filter((s) => s.label === c.scene).sort((a, b) => +b.sure - +a.sure || b.quality - a.quality);
      if (!stock.length) throw new NotUnderstood(`Trong các clip nhà chưa có cảnh ${name}. Hãy thêm clip, hoặc chọn lại loại ở mục Cảnh trong clip nhà.`);
      rows = rows.filter((i) => !now.rows[i].shots.some((s) => label(s.scene) === c.scene));
      if (!rows.length) throw new NotUnderstood(`Đoạn đó đang chiếu cảnh ${name} rồi.`);
      const busy = new Set(now.shots.map((s) => s.scene));
      for (const i of rows) {
        const pick = stock.find((s) => !busy.has(s.id)) ?? stock[0];
        busy.add(pick.id);
        choices[now.rows[i].id] = pick.id;
      }
      return { project: { ...p, choices }, reply: `Đã đặt cảnh ${name} vào ${rows.length > 1 ? `${rows.length} câu` : `câu ${quote(p.phrases[rows[0]].words)}`}.` };
    }
    case "transition": {
      if (c.kind !== "cut" && c.kind !== "blur") throw new NotUnderstood("Bản điện thoại mới có hai kiểu chuyển cảnh: cắt thẳng và lia nhòe.");
      if (!everything) throw new NotUnderstood("Bản điện thoại chỉ đổi được chuyển cảnh cho cả video. Hãy nhắn: chuyển cảnh lia nhòe, hoặc: chuyển cảnh cắt thẳng.");
      return { project: { ...p, look: { ...p.look, whip: c.kind === "cut" ? 0 : 1 } }, reply: c.kind === "cut" ? "Đã đổi mọi chuyển cảnh sang cắt thẳng." : "Đã cho mọi chuyển cảnh lia nhòe." };
    }
    case "cut_silence": case "cut_range": {
      let cuts: Range[];
      if (c.do === "cut_range") {
        const [a, b] = c.where.slice(5).split("-").map(Number);
        if (!(a < now.duration)) throw new NotUnderstood(`Video chỉ dài ${seconds(now.duration)}, không có giây ${a}.`);
        cuts = now.spans.filter((s) => s.start < b && s.end > a).map((s) => [s.from + Math.max(a, s.start) - s.start, s.from + Math.min(b, s.end) - s.start]);
      } else {
        const rows = everything ? null : rowsAt(c.where).map((i) => now.rows[i]);
        cuts = x.gaps.filter(([a, b]) => { const t = toOutput(now.spans, (a + b) / 2); return !rows || rows.some((r) => t >= r.start && t <= r.end); });
      }
      const lost = c.do === "cut_range" ? (w: Word) => cuts.some(([a, b]) => (w.start + w.end) / 2 > a && (w.start + w.end) / 2 < b) : () => false;
      const project = { ...p, cuts: [...p.cuts, ...cuts], phrases: p.phrases.map((f) => ({ ...f, words: f.words.filter((w) => !lost(w)) })).filter((f) => f.words.length) };
      const after = spans(project.cuts, x.length).at(-1)?.end ?? 0, saved = now.duration - after;
      if (saved < 0.05) throw new NotUnderstood(c.do === "cut_silence" ? "Không còn khoảng lặng nào đủ dài để cắt." : "Đoạn đó quá ngắn để cắt.");
      if (after < 1 || !project.phrases.length) throw new NotUnderstood("Cắt như vậy thì không còn gì. Tôi chưa cắt.");
      const words = p.phrases.flatMap((f) => f.words.filter(lost));
      return { project, reply: `Đã cắt ${seconds(saved)}${c.do === "cut_silence" ? " im lặng" : ""}, video còn ${seconds(after)}.${words.length ? ` Mất lời: ${quote(words)}.` : ""}` };
    }
    case "like_sample": {
      const phrases = p.phrases.map((f) => ({ ...f, words: f.words.map(({ look, ...w }) => (look?.hidden ? { ...w, look: { hidden: true } } : w)) }));
      return { project: { ...p, phrases, look: { style: p.look.style, color: "", move: 0 } }, reply: "Đã đưa chữ và chuyển cảnh về đúng kiểu đang chọn. Chữ vẫn tự né mặt." };
    }
    case "add_text": throw new NotUnderstood("Bản điện thoại chưa thêm được chữ riêng, chỉ có chữ theo lời nói. Bạn có thể đổi chữ của một câu.");
    case "preview": throw new NotUnderstood("Bản điện thoại chưa phát thử liền mạch. Bấm vào hình từng câu để xem khung, hoặc nhắn \"xuất video\" để xem cả video.");
    default: throw new NotUnderstood("Tôi chưa làm được việc này.");
  }
}
