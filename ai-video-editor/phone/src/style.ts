/** Kiểu chữ và cách đặt chữ. Ba kiểu mẫu là số đo từ ba video TikTok người dùng gửi (xem PROJECT_STATUS.md). */
import type { Shot } from "./plan.ts";
import { captions, type Word, type WordLook } from "./speech.ts";

export const WIDTH = 1080, HEIGHT = 1920;
const SAFE = { top: 0.09, bottom: 0.8 }; // phía dưới là nút và mô tả của TikTok

interface Ink { font: string; size: number; tracking: number; color: string; stroke?: number; upper?: boolean } // size: phần chiều cao khung; tracking, stroke: phần cỡ chữ
export interface Style { name: string; main: Ink; accent: Ink; shadow: number; y: number; words: number; enter: number; byWord: boolean; whip: number }
// enter: giây trượt lên khi hiện. whip: tỷ lệ chỗ đổi cảnh có lia nhòe.
export const STYLES = {
  m1: { name: "Mẫu 1: chữ giữa khung, từ khóa vàng nghiêng", shadow: 0.35, y: 0.5, words: 3, enter: 0.167, byWord: true, whip: 0.76,
    main: { font: "Inter", size: 0.054, tracking: -0.06, color: "#fbfafd", stroke: 0.05 }, accent: { font: "Roboto nghieng", size: 0.076, tracking: -0.058, color: "#f4ee7b" } },
  m2: { name: "Mẫu 2: chữ nghiêng nhỏ, từ khóa có chân", shadow: 0.35, y: 0.574, words: 4, enter: 0, byWord: true, whip: 0.7,
    main: { font: "Inter nghieng", size: 0.0426, tracking: -0.05, color: "#fcfcfc" }, accent: { font: "Serif nghieng", size: 0.0501, tracking: -0.025, color: "#fbe93d" } },
  m3: { name: "Mẫu 3: chữ đậm phía dưới, từ khóa in hoa có chân", shadow: 0.4, y: 0.774, words: 3, enter: 0, byWord: false, whip: 0.53,
    main: { font: "Montserrat", size: 0.0468, tracking: -0.034, color: "#fcfcfd" }, accent: { font: "Playfair", size: 0.0468, tracking: 0.022, color: "#faef81", upper: true } },
  basic: { name: "Cơ bản: chữ tròn đậm, cắt cảnh thẳng", shadow: 0.65, y: 0.68, words: 4, enter: 0, byWord: true, whip: 0,
    main: { font: "Be Vietnam", size: 0.046, tracking: 0, color: "#ffffff" }, accent: { font: "Be Vietnam", size: 0.046, tracking: 0, color: "#ffd60a" } },
} satisfies Record<string, Style>;
export type StyleName = keyof typeof STYLES;

export interface Face { time: number; box: [number, number, number, number] } // trái, trên, phải, dưới; 0..1 trên khung thành phẩm
export interface Line { words: Word[]; end: number; y: number; behind?: boolean }

/** Mặt người dẫn đang hiện trong khoảng này của video thành phẩm. */
function seenIn(shots: Shot[], faces: Face[], start: number, end: number): Face[] {
  return shots.filter((s) => s.source === "presenter" && s.start < end && s.end > start).flatMap((s) => {
    const a = s.from + Math.max(start, s.start) - s.start, b = s.from + Math.min(end, s.end) - s.start;
    return faces.filter((f) => f.time >= a - 0.8 && f.time <= b + 0.8);
  });
}

/** Chữ thêm: hiện cả dòng cùng lúc bằng kiểu từ khóa, tự xuống dòng, tìm chỗ gần nơi mong muốn nhất mà không đè mặt và chữ khác. */
export interface Title { id: string; text: string; start: number; length: number; look?: WordLook }
export const TITLE_Y = 0.2;
export function placeTitles(titles: Title[], captions: Line[], shots: Shot[], faces: Face[], style: Style): Line[] {
  const out: Line[] = [], tall = (l: Line) => Math.max(...l.words.map((w) => (w.hot ? style.accent : style.main).size * (w.look?.size ?? 1))) * 0.6;
  for (const t of titles) {
    const words = t.text.trim().replace(/\s+/g, " ").replace(/(\d) (?=(?:tỷ|tỉ|triệu|tr|m2|m²|mét|phòng|pn|tầng|lầu|căn)(?!\p{L}))/giu, "$1\u00a0").split(" "), end = t.start + t.length;
    const others = [...captions, ...out].filter((l) => l.words[0].start < end && l.end > t.start), seen = seenIn(shots, faces, t.start, end), behind = t.look?.behind;
    const head = behind && seen.length ? Math.min(...seen.map((f) => f.box[1])) : null; // chữ sau lưng: đầu che một phần dòng cuối
    let best = { cost: Infinity, lines: [] as Line[] };
    for (const shrink of [1, 0.85, 0.72, 0.6]) { // không đủ chỗ trống thì thu nhỏ dần
      const scale = (t.look?.size ?? 1) * shrink * (behind ? 1.25 : 1), size = style.accent.size * scale, step = size * 1.2;
      const fit = Math.max(6, Math.floor((WIDTH * 0.88) / (size * HEIGHT * 0.52))), count = Math.ceil(t.text.length / fit), rows: string[][] = [[]];
      for (const w of words) { // chia các dòng dài gần bằng nhau
        const now = rows.at(-1)!;
        if (now.length && rows.length < count && [...now, w].join(" ").length > (t.text.length / count) * 1.15) rows.push([w]); else now.push(w);
      }
      const half = (rows.length * step) / 2;
      for (let y = SAFE.top + half; y <= SAFE.bottom - half + 1e-9; y += 0.01) {
        const cost = Math.abs(y - (t.look?.y ?? (head === null ? TITLE_Y : head - half + step * 0.3))) + (!behind && seen.some((f) => y - half < f.box[3] + 0.02 && y + half > f.box[1] - 0.02) ? 100 : 0)
          + (others.some((l) => y - half < l.y + tall(l) && y + half > l.y - tall(l)) ? 10 : 0);
        if (cost < best.cost - 1e-9) best = { cost, lines: rows.map((row, i) => ({ words: row.map((text) => ({ text, start: t.start, end, hot: true, look: { ...t.look, size: scale } })), end, y: y - half + step * (i + 0.5), behind })) };
      }
      if (best.cost < 10) break;
    }
    out.push(...best.lines);
  }
  return out;
}

/** Chia cụm và chọn độ cao: trong vùng an toàn, và không che mặt khi hình là người dẫn. */
export function arrange(phrases: Word[][], shots: Shot[], faces: Face[], style: Style, move: number): Line[] {
  const rows = captions(phrases, style.words);
  return rows.map((words, i) => {
    const start = words[0].start, end = Math.min(words.at(-1)!.end + 0.3, rows[i + 1]?.[0].start ?? Infinity);
    const half = Math.max(...words.map((w) => (w.hot ? style.accent : style.main).size * (w.look?.size ?? 1)), style.main.size) * 0.6;
    let y = Math.min(SAFE.bottom - half, Math.max(SAFE.top + half, words.find((w) => w.look?.y !== undefined)?.look?.y ?? style.y + move));
    const seen = seenIn(shots, faces, start, end);
    if (seen.length) {
      const top = Math.min(...seen.map((f) => f.box[1])) - 0.02, bottom = Math.max(...seen.map((f) => f.box[3])) + 0.02;
      if (y - half < bottom && y + half > top) {
        if (bottom + 2 * half <= SAFE.bottom) y = bottom + half;
        else if (top - 2 * half >= SAFE.top) y = top - half;
      }
    }
    return { words, end, y };
  });
}

/** Những chỗ đổi cảnh có lia nhòe, rải đều theo tỷ lệ của video mẫu. */
export function whips(shots: Shot[], share: number): number[] {
  const cuts = shots.slice(1).filter((s, i) => s.source !== shots[i].source || s.scene !== shots[i].scene).map((s) => s.start);
  return cuts.filter((_, n) => Math.floor((n + 1) * share + 1e-9) > Math.floor(n * share + 1e-9));
}

export type Pen = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export const fonts = (style: Style) => Promise.all([style.main, style.accent].map((ink) => document.fonts.load(`80px "${ink.font}"`, "ệ")));

export function drawLines(g: Pen, lines: Line[], t: number, style: Style) {
  for (const line of lines) if (t >= line.words[0].start && t < line.end) drawLine(g, line, t, style);
}
function drawLine(g: Pen, line: Line, t: number, style: Style) {
  // Đo và vẽ từng chữ cái, vì Safari cũ không có letterSpacing.
  const word = (w: Word, shrink: number) => {
    const base: Ink = w.hot ? style.accent : style.main, ink: Ink = { ...base, color: w.look?.color ?? base.color, upper: w.look?.upper ?? base.upper };
    const em = ink.size * (w.look?.size ?? 1) * HEIGHT * shrink;
    g.font = `${em}px "${ink.font}"`;
    let at = 0;
    const letters = [...(ink.upper ? w.text.toUpperCase() : w.text).normalize("NFC")].map((c) => { const x = at; at += g.measureText(c).width + ink.tracking * em; return { c, x }; });
    return { ink, em, letters, width: at - ink.tracking * em, start: w.start };
  };
  const space = (shrink: number) => style.main.size * HEIGHT * shrink * 0.24;
  const wide = line.words.reduce((sum, w) => sum + word(w, 1).width + space(1), -space(1));
  const shrink = Math.min(1, (WIDTH * 0.88) / wide);
  let x = (WIDTH - wide * shrink) / 2;
  g.textBaseline = "alphabetic";
  g.lineJoin = "round";
  for (const w of line.words.map((v) => word(v, shrink))) {
    const since = t - (style.byWord ? w.start : line.words[0].start);
    if (since < 0) break;
    const left = style.enter && since < style.enter ? (1 - (since + 1 / 30) / style.enter) ** 3 : 0;
    const y = line.y * HEIGHT + style.main.size * HEIGHT * shrink * 0.36 + Math.max(0, left) * 0.7 * w.em;
    g.globalAlpha = Math.min(1, (1 - Math.max(0, left)) * 1.5);
    g.font = `${w.em}px "${w.ink.font}"`;
    const all = (draw: (c: string, x: number) => void) => w.letters.forEach((l) => draw(l.c, x + l.x));
    // Bóng và viền vẽ trước cho cả từ, để không đè lên chữ cái bên cạnh.
    const dark = w.ink.color === "#111111"; // chữ đen thì viền và bóng trắng
    g.shadowColor = dark ? "rgba(255,255,255,.7)" : `rgba(0,0,0,${style.shadow})`;
    g.shadowBlur = w.em * 0.2;
    g.shadowOffsetY = w.em * 0.04;
    if (w.ink.stroke) {
      g.strokeStyle = dark ? "#fff" : "#000";
      g.lineWidth = w.ink.stroke * 2 * w.em;
      all((c, at) => g.strokeText(c, at, y));
    } else all((c, at) => { g.fillStyle = w.ink.color; g.fillText(c, at, y); });
    g.shadowColor = "transparent";
    g.fillStyle = w.ink.color;
    all((c, at) => g.fillText(c, at, y));
    x += w.width + space(shrink);
  }
  g.globalAlpha = 1;
}

const small = () => new OffscreenCanvas(WIDTH / 2, HEIGHT / 2);
let copy: OffscreenCanvas | null = null;
/** Lia nhòe: hình trượt ngang nhanh dần rồi chậm dần quanh điểm cắt, kéo vệt bằng nhiều lớp chồng. */
export function whip(g: Pen, cuts: number[], t: number) {
  const cut = cuts.find((c) => Math.abs(t - c) < 0.11);
  if (cut === undefined) return;
  const amount = 1 - Math.abs(t - cut) / 0.11, shift = 0.25 * WIDTH * amount ** 2 * (t < cut ? -1 : 1), reach = 0.2 * WIDTH * amount;
  const margin = Math.abs(shift) + reach / 2, layers = 14;
  copy ??= small();
  copy.getContext("2d")!.drawImage(g.canvas, 0, 0, copy.width, copy.height);
  for (let i = 0; i < layers; i++) {
    g.globalAlpha = 1 / (i + 1);
    g.drawImage(copy, shift + (i / (layers - 1) - 0.5) * reach - margin, 0, WIDTH + 2 * margin, HEIGHT);
  }
  g.globalAlpha = 1;
}
