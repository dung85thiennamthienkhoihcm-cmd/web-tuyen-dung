/** Tách tiếng ở chỗ ngắt hơi và chia mốc thời gian cho từng từ. */
export const RATE = 16000;
const HOP = RATE / 50; // 20 ms

export interface Word { text: string; start: number; end: number; hot?: boolean; look?: WordLook } // hot: từ khóa, tô màu nhấn
export interface WordLook { color?: string; size?: number; upper?: boolean; y?: number; behind?: boolean; hidden?: boolean } // chỉnh riêng; y: phần chiều cao khung
export interface Piece { start: number; end: number; voiced: boolean[] } // giây; voiced: mỗi ô 20 ms

function levels(audio: Float32Array) {
  const level: number[] = [];
  for (let i = 0; i + HOP <= audio.length; i += HOP) {
    let sum = 0;
    for (let j = i; j < i + HOP; j++) sum += audio[j] ** 2;
    level.push(10 * Math.log10(sum / HOP + 1e-9));
  }
  const sorted = [...level].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.05)], high = sorted[Math.floor(sorted.length * 0.9)];
  return { level, low, high };
}

/** Khoảng lặng cắt được, đã chừa hơi thở hai bên để không mất đuôi từ. Ngưỡng sát tiếng nền, vì cắt nhầm lời nhỏ tệ hơn bỏ sót. */
export function silences(audio: Float32Array): [number, number][] {
  const { level, low, high } = levels(audio), out: [number, number][] = [];
  if (high < -60 || high - low < 15) return []; // tiếng nền gần bằng tiếng nói: không phân biệt chắc được
  const limit = Math.min(high - 18, low + (high - low) * 0.4), end = level.length;
  for (let i = 0; i < end; i++) {
    if (level[i] > limit) continue;
    const from = i;
    while (i < end && level[i] <= limit) i++;
    const a = from ? from / 50 + 0.2 : 0, b = i < end ? i / 50 - 0.15 : audio.length / RATE;
    if (b - a >= 0.2) out.push([a, b]);
  }
  return out;
}

export function split(audio: Float32Array): Piece[] {
  const { level, low, high } = levels(audio);
  if (high < -60) return []; // gần như không có tiếng
  // Ngưỡng giữa tiếng nền và tiếng nói của chính clip này; clip nói liền không nghỉ thì tiếng nền lấy thấp hơn tiếng nói 30 dB.
  const limit = high - Math.max(12, Math.min(30, high - low) * 0.6);
  const voiced = level.map((v) => v > limit);

  const pieces: Piece[] = [];
  const push = (a: number, b: number) => {
    while (a < b && !voiced[a]) a++;
    while (b > a && !voiced[b - 1]) b--;
    if (b - a < 10) return;
    a = Math.max(0, a - 5);
    b = Math.min(level.length, b + 8);
    pieces.push({ start: a / 50, end: b / 50, voiced: voiced.slice(a, b) });
  };
  let start = 0, quiet = 0;
  for (let i = 0; i < level.length; i++) {
    quiet = voiced[i] ? 0 : quiet + 1;
    const length = i - start;
    if (quiet >= 12 && length > 125) { // nghỉ 0,24 giây sau ít nhất 2,5 giây
      push(start, i);
      start = i;
    } else if (length >= 600) { // 12 giây chưa nghỉ: cắt ở chỗ nhỏ tiếng nhất trong 5 giây cuối
      let cut = i - 250;
      for (let j = cut; j < i; j++) if (level[j] < level[cut]) cut = j;
      push(start, cut);
      start = cut;
    }
  }
  push(start, level.length);
  return pieces;
}

/** Tiếng Việt mỗi từ một âm tiết, nên chia đều theo phần có tiếng là gần đúng. */
export function timed(text: string, piece: Piece): Word[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const slots = piece.voiced.flatMap((v, i) => (v ? [i] : []));
  const at = (n: number) => piece.start + slots[Math.min(slots.length - 1, Math.floor((n / words.length) * slots.length))] / 50;
  return words.map((w, i) => ({ text: w, start: at(i), end: i + 1 < words.length ? at(i + 1) : piece.end }));
}

/** Cụm chữ hiện cùng lúc, không vắt qua chỗ nghỉ. */
export function captions(sentences: Word[][], most = 4): Word[][] {
  return sentences.flatMap((all) => {
    const words = all.filter((w) => !w.look?.hidden);
    const rows = Math.ceil(words.length / most);
    return Array.from({ length: rows }, (_, i) => words.slice(Math.round((i * words.length) / rows), Math.round(((i + 1) * words.length) / rows)));
  }).filter((c) => c.length);
}
