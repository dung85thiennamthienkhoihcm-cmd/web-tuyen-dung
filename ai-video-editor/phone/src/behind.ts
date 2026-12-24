/** Chữ sau lưng người: tách người từng khung (MediaPipe Selfie Segmentation), rồi vẽ chữ nằm giữa nền và người. */
import type { Built } from "./edit.ts";
import { frames, type Clip } from "./movie.ts";
import type { Shot } from "./plan.ts";
import { run } from "./run.ts";
import { drawLines, HEIGHT, whip, WIDTH, type Line, type Pen, type Style } from "./style.ts";

const SIDE = 256, FPS = 30, BATCH = 120;
let owner = "";
const masks = new Map<number, Uint8Array>(); // khung thứ mấy của clip gốc → độ phủ của người

/** Tách người ở những khung có chữ sau lưng mà chưa tách. only: chỉ giây này, dùng khi xem một khung. */
export async function prepare(clip: Clip, built: Pick<Built, "lines" | "shots">, stop: AbortSignal, progress: (value: number) => void, only?: number): Promise<void> {
  if (owner !== clip.id) { masks.clear(); owner = clip.id; }
  const wanted = new Set<number>();
  for (const line of built.lines) if (line.behind) for (const s of built.shots) if (s.source === "presenter") {
    const a = Math.max(line.words[0].start, s.start), b = Math.min(line.end, s.end);
    if (only !== undefined ? only >= a && only < b : a < b)
      for (let t = only ?? a; t < (only === undefined ? b + 1 / FPS : only + 0.001); t += 1 / FPS) wanted.add(Math.round((s.from + t - s.start) * FPS));
  }
  const missing = [...wanted].filter((k) => !masks.has(k)).sort((a, b) => a - b);
  for (let i = 0; i < missing.length; i += BATCH) {
    const keys = missing.slice(i, i + BATCH), images = await frames(clip, keys.map((k) => k / FPS), SIDE, stop);
    const found = await run<Uint8Array[]>({ kind: "person", images, side: SIDE, model: new URL("./tach-nguoi.onnx", location.href).href }, "bộ tách người", stop,
      (_, value) => progress((i + value * keys.length) / missing.length));
    keys.forEach((k, n) => masks.set(k, found[n]));
  }
}

let person: OffscreenCanvasRenderingContext2D | null = null, small: OffscreenCanvasRenderingContext2D | null = null;
/** Vẽ mọi thứ nằm trên khung hình gốc: chữ sau lưng, lia nhòe, chữ phía trước. source: giây của clip gốc đang hiện. */
export function compose(g: Pen, lines: Line[], style: Style, cuts: number[], shot: Shot, source: number, t: number) {
  const back = lines.filter((l) => l.behind && t >= l.words[0].start && t < l.end), key = Math.round(source * FPS);
  const mask = back.length && shot.source === "presenter" ? [0, -1, 1, -2, 2, -3, 3].map((d) => masks.get(key + d)).find(Boolean) : undefined;
  if (mask) {
    small ??= new OffscreenCanvas(SIDE, SIDE).getContext("2d")!;
    const image = new ImageData(SIDE, SIDE);
    for (let i = 0; i < mask.length; i++) image.data[i * 4 + 3] = mask[i];
    small.putImageData(image, 0, 0);
    person ??= new OffscreenCanvas(WIDTH, HEIGHT).getContext("2d")!;
    person.globalCompositeOperation = "copy";
    person.drawImage(g.canvas, 0, 0);
    person.globalCompositeOperation = "destination-in";
    person.imageSmoothingQuality = "high";
    person.drawImage(small.canvas, 0, 0, WIDTH, HEIGHT);
    drawLines(g, back, t, style);
    g.drawImage(person.canvas, 0, 0);
  }
  whip(g, cuts, t);
  drawLines(g, mask ? lines.filter((l) => !l.behind) : lines, t, style);
}
