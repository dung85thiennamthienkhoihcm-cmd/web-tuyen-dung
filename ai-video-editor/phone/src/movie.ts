/** Đọc clip, lấy tiếng, lấy khung để nhận cảnh, và xuất MP4 có chữ. Mọi việc nằm trong trình duyệt. */
import {
  ALL_FORMATS, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, Input, Mp4OutputFormat, Output, VideoSample, VideoSampleSink,
  VideoSampleSource, type InputAudioTrack, type InputVideoTrack,
} from "mediabunny";
import { LABELS, type Label, type Scene, type Shot } from "./plan.ts";
import { RATE, type Word } from "./speech.ts";

export const LIMIT = 90; // giây lời dẫn
export const WIDTH = 1080, HEIGHT = 1920, FPS = 30;
export interface Clip { id: string; name: string; video: InputVideoTrack; audio: InputAudioTrack | null; first: number; duration: number; width: number; height: number; summary: string }

export async function open(file: File): Promise<Clip> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack().catch(() => { throw new Error(`Không đọc được "${file.name}". Hãy chọn video MP4 hoặc MOV.`); });
  if (!video) throw new Error(`"${file.name}" không có hình.`);
  const audio = await input.getPrimaryAudioTrack();
  const [width, height, codec, stats, duration, audioCodec, color, decodable, first] = await Promise.all([
    video.getDisplayWidth(), video.getDisplayHeight(), video.getCodecParameterString(), video.computePacketStats(90), input.computeDuration(), audio?.getCodec(),
    video.getColorSpace(), video.canDecode(), video.getFirstTimestamp()]);
  const summary = `${width}x${height}, ${stats.averagePacketRate.toFixed(0)} fps, ${codec}, màu ${color.transfer ?? "không ghi"}, tiếng ${audioCodec ?? "không"}, `
    + `${duration.toFixed(1)} giây, ${(file.size / 1e6).toFixed(0)} MB`;
  if (!decodable) throw new Error(`Trình duyệt này không đọc được "${file.name}" (${codec}).`);
  // Tên tệp có thể đổi mỗi lần chọn từ thư viện ảnh, nên nhận ra clip cũ bằng dung lượng và thời lượng.
  return { id: `${file.size}-${duration.toFixed(3)}`, name: file.name, video, audio, first: Math.max(0, first), duration, width, height, summary };
}

// ---------- Tiếng ----------

/** Chép nguyên gói tiếng, không giải nén, nên giọng giữ đúng như file gốc. */
async function copyAudio(track: InputAudioTrack, source: EncodedAudioPacketSource, end: number) {
  const decoderConfig = await track.getDecoderConfig() ?? undefined;
  for await (const packet of new EncodedPacketSink(track).packets()) {
    if (packet.timestamp >= end) break;
    if (packet.timestamp >= 0) await source.add(packet, { decoderConfig });
  }
  source.close();
}
async function audioSource(track: InputAudioTrack) {
  const codec = await track.getCodec();
  if (!codec || !new Mp4OutputFormat().getSupportedAudioCodecs().includes(codec)) throw new Error(`Chưa hỗ trợ kiểu tiếng ${codec ?? "này"}.`);
  return new EncodedAudioPacketSource(codec);
}

/** Tiếng 16 kHz một kênh cho bộ nghe. Dùng bộ giải mã của trang vì iOS trước bản 26 chưa có AudioDecoder. */
export async function sound(clip: Clip, end: number): Promise<Float32Array> {
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const source = await audioSource(clip.audio!);
  output.addAudioTrack(source);
  await output.start();
  await copyAudio(clip.audio!, source, end);
  await output.finalize();
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(output.target.buffer!);
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) decoded.getChannelData(c).forEach((v, i) => { mono[i] += v / decoded.numberOfChannels; });
  return mono;
}

// ---------- Cảnh nhà ----------

export interface Look { time: number; image: Float32Array; tiny: number[]; sharp: number; thumb: string }
const MEAN = [0.48145466, 0.4578275, 0.40821073], STD = [0.26862954, 0.26130258, 0.27577711];
const canvasOf = (w: number, h: number) => new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;

/** Lấy khoảng một khung mỗi giây. Chỉ đọc khung chính của video, không phải giải mã cả clip 4K. */
export async function looks(clip: Clip): Promise<Look[]> {
  const packets = new EncodedPacketSink(clip.video), times: number[] = [];
  const step = Math.max(0.9, clip.duration / 90);
  for (let p = await packets.getFirstKeyPacket(); p; p = await packets.getNextKeyPacket(p)) {
    if (p.timestamp < 0) continue;
    if (times.length) while (p.timestamp - times.at(-1)! > step * 1.6) times.push(times.at(-1)! + step); // khung chính quá thưa: lấy thêm ở giữa
    if (!times.length || p.timestamp - times.at(-1)! >= step) times.push(p.timestamp);
  }
  while (clip.duration - times.at(-1)! > step * 1.6) times.push(times.at(-1)! + step);
  const square = canvasOf(224, 224), tiny = canvasOf(18, 32);
  const small = document.createElement("canvas");
  small.height = 160;
  small.width = Math.round((160 * clip.width) / clip.height);
  const s = small.getContext("2d", { willReadFrequently: true })!;
  const found: Look[] = [];
  for await (const sample of new VideoSampleSink(clip.video).samplesAtTimestamps(times)) {
    if (!sample) continue;
    sample.draw(square, 0, 0, 224, 224);
    sample.draw(tiny, 0, 0, 18, 32);
    sample.draw(s, 0, 0, small.width, small.height);
    const time = sample.timestamp;
    sample.close();
    const px = square.getImageData(0, 0, 224, 224).data, image = new Float32Array(3 * 224 * 224);
    for (let i = 0; i < 224 * 224; i++) for (let c = 0; c < 3; c++) image[c * 224 * 224 + i] = (px[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    found.push({ time, image, tiny: gray(tiny.getImageData(0, 0, 18, 32).data), sharp: sharpness(gray(px), 224), thumb: small.toDataURL("image/jpeg", 0.6) });
  }
  return found;
}
function gray(px: Uint8ClampedArray): number[] {
  return Array.from({ length: px.length / 4 }, (_, i) => px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114);
}
function sharpness(g: number[], w: number): number {
  let sum = 0, squares = 0, n = 0;
  for (let i = w + 1; i < g.length - w - 1; i++) { const v = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i]; sum += v; squares += v * v; n++; }
  return Math.log1p(squares / n - (sum / n) ** 2);
}

const CUT = 30; // độ lệch sáng trung bình giữa hai khung, thang 255
/** Tìm chỗ hình đổi hẳn giữa hai khung đã lấy; quay liền không cắt thì lấy điểm giữa. */
async function border(clip: Clip, a: number, b: number): Promise<number> {
  const g = canvasOf(18, 32), times = Array.from({ length: Math.ceil((b - a) * 10) + 1 }, (_, i) => Math.min(b, a + i / 10));
  let last: number[] | null = null, most = 25, at = (a + b) / 2;
  for await (const sample of new VideoSampleSink(clip.video).samplesAtTimestamps(times)) {
    if (!sample) continue;
    sample.draw(g, 0, 0, 18, 32);
    const now = gray(g.getImageData(0, 0, 18, 32).data), diff = last ? now.reduce((sum, v, i) => sum + Math.abs(v - last![i]), 0) / now.length : 0;
    if (diff > most) { most = diff; at = sample.timestamp; }
    last = now;
    sample.close();
  }
  return at;
}

/** Gộp các khung liền nhau cùng loại thành cảnh; ngắt ở chỗ hình đổi hẳn. */
export async function toScenes(clip: Clip, frames: Look[], chances: number[][]): Promise<Scene[]> {
  const kinds = (Object.keys(LABELS) as Label[]).filter((l) => l !== "other");
  const mean = (a: number, b: number) => kinds.map((_, k) => chances.slice(a, b).reduce((sum, c) => sum + c[k], 0) / (b - a));
  const best = (v: number[]) => v.indexOf(Math.max(...v));
  const smooth = chances.map((_, i) => best(mean(Math.max(0, i - 1), Math.min(chances.length, i + 2))));
  const change = frames.map((f, i) => i ? f.tiny.reduce((sum, v, j) => sum + Math.abs(v - frames[i - 1].tiny[j]), 0) / f.tiny.length : 0);
  let starts = frames.flatMap((_, i) => (!i || smooth[i] !== smooth[i - 1] || change[i] > CUT ? [i] : []));
  const end = (n: number) => (n < starts.length ? frames[starts[n]].time : clip.duration);
  // Đoạn dưới 1,5 giây nhập vào đoạn trước, trừ khi hình bị cắt hẳn sang cảnh khác.
  for (let n = starts.length - 1; n > 0; n--) if (change[starts[n]] < CUT && end(n + 1) - frames[starts[n]].time < 1.5) starts = starts.filter((_, i) => i !== n);
  if (starts.length > 1 && change[starts[1]] < CUT && end(1) < 1.5) starts.splice(1, 1);
  const bounds = [clip.first];
  for (const a of starts.slice(1)) bounds.push(await border(clip, frames[a - 1].time, frames[a].time));
  bounds.push(clip.duration);
  return starts.map((a, n) => {
    const b = starts[n + 1] ?? frames.length, m = mean(a, b), top = best(m);
    const steady = Math.exp(-change.slice(a + 1, b).reduce((x, y) => x + y, 0) / Math.max(1, b - a - 1) / 25);
    const crisp = Math.min(1, frames.slice(a, b).reduce((x, f) => x + f.sharp, 0) / (b - a) / 7);
    const from = bounds[n] + (n ? 0.1 : 0); // chừa 0,1 giây để không dính khung của cảnh bên cạnh
    return { id: `${clip.id}/${n}`, clip: clip.id, start: from, end: Math.max(from + 0.1, bounds[n + 1] - 0.1), label: m[top] >= 0.45 ? kinds[top] : "other",
      sure: m[top] >= 0.6, quality: (steady + crisp) / 2, thumb: frames[(a + b) >> 1].thumb };
  });
}

// ---------- Vẽ và xuất ----------

type Pen = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export interface Style { color: string } // màu từ khóa

/** Phủ kín khung dọc, cắt bớt hai bên hoặc trên dưới. */
function fill(g: Pen, sample: VideoSample, clip: Clip) {
  const scale = Math.max(WIDTH / clip.width, HEIGHT / clip.height), w = WIDTH / scale, h = HEIGHT / scale;
  sample.draw(g, (clip.width - w) / 2, (clip.height - h) / 2, w, h, 0, 0, WIDTH, HEIGHT);
}

function caption(g: Pen, rows: Word[][], t: number, look: Style) {
  const now = rows.find((c, i) => t >= c[0].start && t < Math.min(c.at(-1)!.end + 0.3, rows[i + 1]?.[0].start ?? Infinity));
  if (!now) return;
  let size = 88;
  g.font = `${size}px "Chu video"`;
  const wide = g.measureText(now.map((w) => w.text).join(" ")).width;
  if (wide > 860) g.font = `${(size *= 860 / wide)}px "Chu video"`;
  const space = g.measureText(" ").width;
  let x = (WIDTH - Math.min(wide, 860)) / 2;
  g.textBaseline = "middle";
  g.shadowColor = "rgba(0,0,0,.65)";
  g.shadowBlur = size * 0.25;
  g.shadowOffsetY = size * 0.05;
  for (const w of now) {
    if (t < w.start) break;
    g.fillStyle = w.hot ? look.color : "#fff";
    g.fillText(w.text, x, HEIGHT * 0.68);
    x += g.measureText(w.text).width + space;
  }
  g.shadowColor = "transparent";
}
const inside = (clip: Clip, t: number) => Math.min(Math.max(t, clip.first), clip.duration - 0.02);
export const ready = () => document.fonts.load('80px "Chu video"', "ệ");

/** Vẽ đúng khung hình sẽ có trong bản xuất. */
export async function still(g: CanvasRenderingContext2D, clips: Map<string, Clip>, shots: Shot[], rows: Word[][], look: Style, t: number) {
  const shot = shots.find((s) => t < s.end) ?? shots.at(-1)!, clip = clips.get(shot.source)!;
  await ready();
  const sample = await new VideoSampleSink(clip.video).getSample(inside(clip, shot.from + t - shot.start));
  if (!sample) return;
  fill(g, sample, clip);
  sample.close();
  caption(g, rows, t, look);
}

export async function make(clips: Map<string, Clip>, shots: Shot[], rows: Word[][], look: Style, stop: AbortSignal, progress: (value: number) => void): Promise<File> {
  await ready();
  const voice = clips.get("presenter")!, duration = shots.at(-1)!.end;
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT), g = canvas.getContext("2d", { alpha: false })!;
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const video = new VideoSampleSource({ codec: "avc", bitrate: 10e6, keyFrameInterval: 2 }), audio = await audioSource(voice.audio!);
  output.addVideoTrack(video, { frameRate: FPS });
  output.addAudioTrack(audio);
  await output.start();
  const draw = async () => {
    for (const shot of shots) {
      const clip = clips.get(shot.source)!, a = Math.round(shot.start * FPS), b = Math.round(shot.end * FPS);
      const times = Array.from({ length: b - a }, (_, i) => inside(clip, shot.from + (a + i) / FPS - shot.start));
      let slot = a;
      for await (const sample of new VideoSampleSink(clip.video).samplesAtTimestamps(times)) {
        if (stop.aborted) { sample?.close(); throw new DOMException("Đã dừng.", "AbortError"); }
        if (sample) { fill(g, sample, clip); sample.close(); caption(g, rows, slot / FPS, look); }
        const frame = new VideoSample(canvas, { timestamp: slot / FPS, duration: 1 / FPS });
        await video.add(frame);
        frame.close();
        progress(++slot / FPS / duration);
      }
    }
    video.close();
  };
  try {
    await Promise.all([draw(), copyAudio(voice.audio!, audio, duration)]);
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return new File([output.target.buffer!], "video-nha-dat.mp4", { type: "video/mp4" });
}
