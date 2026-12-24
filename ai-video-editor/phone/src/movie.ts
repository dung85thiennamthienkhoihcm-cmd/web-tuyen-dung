/** Đọc clip, lấy tiếng, lấy khung để nhận cảnh, và xuất MP4 có chữ. Mọi việc nằm trong trình duyệt. */
import {
  ALL_FORMATS, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, Input, Mp4OutputFormat, Output, VideoSample, VideoSampleSink,
  VideoSampleSource, type InputAudioTrack, type InputVideoTrack,
} from "mediabunny";
import { LABELS, type Label, type Scene, type Shot } from "./plan.ts";
import { toOutput, toSource, type Span } from "./edit.ts";
import { RATE } from "./speech.ts";
import { compose } from "./behind.ts";
import { fonts, HEIGHT, whips, WIDTH, type Line, type Pen, type Style } from "./style.ts";

export const LIMIT = 90; // giây lời dẫn
const FPS = 30;
export interface Clip { id: string; name: string; file: File; video: InputVideoTrack; audio: InputAudioTrack | null; first: number; duration: number; width: number; height: number; summary: string }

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
  return { id: `${file.size}-${duration.toFixed(3)}`, name: file.name, file, video, audio, first: Math.max(0, first), duration, width, height, summary };
}

// ---------- Tiếng ----------

/** Chép nguyên gói tiếng, không giải nén, nên giọng giữ đúng như file gốc. Chỗ cắt thì bỏ hẳn gói; lệch với hình không quá một gói (khoảng 0,02 giây) và không cộng dồn. */
async function copyAudio(track: InputAudioTrack, source: EncodedAudioPacketSource, kept: Span[]) {
  const last = kept.at(-1)!, length = last.end, end = last.from + last.end - last.start, cut = kept.length > 1 || kept[0].from > 0;
  let now: number | undefined; // giờ trên video thành phẩm
  const decoderConfig = await track.getDecoderConfig() ?? undefined;
  for await (const packet of new EncodedPacketSink(track).packets()) {
    if (packet.timestamp >= end || (now ?? 0) >= length) break;
    if (packet.timestamp < 0) continue;
    if (!cut) { await source.add(packet, { decoderConfig }); continue; }
    now ??= packet.timestamp;
    if (packet.timestamp + packet.duration / 2 < toSource(kept, now)) continue;
    const due = toOutput(kept, packet.timestamp);
    if (due - now > packet.duration) now = due; // file gốc bị hở tiếng: giữ nguyên chỗ hở
    await source.add(packet.clone({ timestamp: now }), { decoderConfig });
    now += packet.duration;
  }
  source.close();
}
async function audioSource(track: InputAudioTrack) {
  const codec = await track.getCodec();
  if (!codec || !new Mp4OutputFormat().getSupportedAudioCodecs().includes(codec)) throw new Error(`Chưa hỗ trợ kiểu tiếng ${codec ?? "này"}.`);
  return new EncodedAudioPacketSource(codec);
}

/** Riêng phần tiếng đã cắt, thành một tệp MP4 nhỏ. */
export async function track(clip: Clip, kept: Span[]): Promise<ArrayBuffer> {
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const source = await audioSource(clip.audio!);
  output.addAudioTrack(source);
  await output.start();
  await copyAudio(clip.audio!, source, kept);
  await output.finalize();
  return output.target.buffer!;
}

/** Tiếng 16 kHz một kênh cho bộ nghe. Dùng bộ giải mã của trang vì iOS trước bản 26 chưa có AudioDecoder. */
export async function sound(clip: Clip, end: number): Promise<Float32Array> {
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await track(clip, [{ start: 0, end, from: 0 }]));
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) decoded.getChannelData(c).forEach((v, i) => { mono[i] += v / decoded.numberOfChannels; });
  return mono;
}

// ---------- Cảnh nhà ----------

export interface Look { time: number; image: Uint8ClampedArray; tiny: number[]; sharp: number; thumb: string }
const canvasOf = (w: number, h: number) => new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true })!;

/** Khoảng một mốc mỗi giây, trúng khung chính của video để không phải giải mã cả clip 4K. */
async function moments(clip: Clip, end: number): Promise<number[]> {
  const packets = new EncodedPacketSink(clip.video), times: number[] = [], step = Math.max(0.9, end / 90);
  for (let p = await packets.getFirstKeyPacket(); p && p.timestamp < end; p = await packets.getNextKeyPacket(p)) {
    if (p.timestamp < 0) continue;
    if (times.length) while (p.timestamp - times.at(-1)! > step * 1.6) times.push(times.at(-1)! + step); // khung chính quá thưa: lấy thêm ở giữa
    if (!times.length || p.timestamp - times.at(-1)! >= step) times.push(p.timestamp);
  }
  while (end - times.at(-1)! > step * 1.6) times.push(times.at(-1)! + step);
  return times;
}

export const FACE_W = 360, FACE_H = 640;
/** Khung người dẫn thu nhỏ, đã cắt đúng như bản xuất, để tìm mặt. */
export async function portraits(clip: Clip, end: number): Promise<{ time: number; image: Uint8ClampedArray }[]> {
  const g = canvasOf(FACE_W, FACE_H), found = [];
  for await (const sample of new VideoSampleSink(clip.video).samplesAtTimestamps(await moments(clip, end))) {
    if (!sample) continue;
    fill(g, sample, clip, FACE_W, FACE_H);
    found.push({ time: sample.timestamp, image: g.getImageData(0, 0, FACE_W, FACE_H).data });
    sample.close();
  }
  return found;
}

/** Các khung người dẫn đúng như bản xuất, ép về hình vuông cho bộ tách người. */
export async function frames(clip: Clip, times: number[], side: number, stop: AbortSignal): Promise<Uint8ClampedArray[]> {
  const g = canvasOf(side, side), found: Uint8ClampedArray[] = [];
  g.setTransform(side / WIDTH, 0, 0, side / HEIGHT, 0, 0);
  g.imageSmoothingQuality = "high";
  for await (const sample of new VideoSampleSink(clip.video).samplesAtTimestamps(times.map((t) => inside(clip, t)))) {
    if (stop.aborted) { sample?.close(); throw new DOMException("Đã dừng.", "AbortError"); }
    if (sample) { fill(g, sample, clip); sample.close(); }
    found.push(g.getImageData(0, 0, side, side).data);
  }
  return found;
}

export async function looks(clip: Clip): Promise<Look[]> {
  const times = await moments(clip, clip.duration);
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
    const image = square.getImageData(0, 0, 224, 224).data;
    found.push({ time, image, tiny: gray(tiny.getImageData(0, 0, 18, 32).data), sharp: sharpness(gray(image), 224), thumb: small.toDataURL("image/jpeg", 0.6) });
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
  return starts.map((a, n): Scene => {
    const b = starts[n + 1] ?? frames.length, m = mean(a, b), top = best(m);
    const steady = Math.exp(-change.slice(a + 1, b).reduce((x, y) => x + y, 0) / Math.max(1, b - a - 1) / 25);
    const crisp = Math.min(1, frames.slice(a, b).reduce((x, f) => x + f.sharp, 0) / (b - a) / 7);
    const from = bounds[n] + (n ? 0.1 : 0); // chừa 0,1 giây để không dính khung của cảnh bên cạnh
    return { id: `${clip.id}/${n}`, clip: clip.id, start: from, end: Math.max(from + 0.1, bounds[n + 1] - 0.1), label: m[top] >= 0.45 ? kinds[top] : "other",
      sure: m[top] >= 0.6, quality: (steady + crisp) / 2, thumb: frames[(a + b) >> 1].thumb };
  }).filter((s) => s.end - s.start >= 0.5);
}

// ---------- Vẽ và xuất ----------

/** Phủ kín khung dọc, cắt bớt hai bên hoặc trên dưới. */
function fill(g: Pen, sample: VideoSample, clip: Clip, width = WIDTH, height = HEIGHT) {
  const scale = Math.max(width / clip.width, height / clip.height), w = width / scale, h = height / scale;
  sample.draw(g, (clip.width - w) / 2, (clip.height - h) / 2, w, h, 0, 0, width, height);
}

const inside = (clip: Clip, t: number) => Math.min(Math.max(t, clip.first), clip.duration - 0.02);

/** Vẽ đúng khung hình sẽ có trong bản xuất. */
export async function still(g: CanvasRenderingContext2D, clips: Map<string, Clip>, shots: Shot[], lines: Line[], style: Style, t: number) {
  const shot = shots.find((s) => t < s.end) ?? shots.at(-1)!, clip = clips.get(shot.source)!;
  await fonts(style);
  const sample = await new VideoSampleSink(clip.video).getSample(inside(clip, shot.from + t - shot.start));
  if (!sample) return;
  fill(g, sample, clip);
  sample.close();
  compose(g, lines, style, whips(shots, style.whip), shot, shot.from + t - shot.start, t);
}

export async function make(clips: Map<string, Clip>, shots: Shot[], lines: Line[], style: Style, kept: Span[], stop: AbortSignal, progress: (value: number) => void): Promise<File> {
  await fonts(style);
  const voice = clips.get("presenter")!, duration = shots.at(-1)!.end, cuts = whips(shots, style.whip);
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
        if (sample) { fill(g, sample, clip); sample.close(); compose(g, lines, style, cuts, shot, shot.from + slot / FPS - shot.start, slot / FPS); }
        const frame = new VideoSample(canvas, { timestamp: slot / FPS, duration: 1 / FPS });
        await video.add(frame);
        frame.close();
        progress(++slot / FPS / duration);
      }
    }
    video.close();
  };
  try {
    await Promise.all([draw(), copyAudio(voice.audio!, audio, kept)]);
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return new File([output.target.buffer!], "video-nha-dat.mp4", { type: "video/mp4" });
}
