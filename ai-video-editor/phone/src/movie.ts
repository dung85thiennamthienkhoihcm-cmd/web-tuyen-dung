/** Đọc clip, lấy tiếng, và xuất MP4 có chữ. Mọi việc nằm trong trình duyệt. */
import {
  ALL_FORMATS, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, Input, Mp4OutputFormat, Output, VideoSample, VideoSampleSink,
  VideoSampleSource, type InputAudioTrack, type InputVideoTrack,
} from "mediabunny";
import { RATE, type Word } from "./speech";

export const LIMIT = 60; // giây
export interface Clip { video: InputVideoTrack; audio: InputAudioTrack; duration: number; width: number; height: number; summary: string; decodable: boolean }

export async function open(file: File): Promise<Clip> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack().catch(() => { throw new Error("Không đọc được tệp này. Hãy chọn một video MP4 hoặc MOV."); });
  const audio = await input.getPrimaryAudioTrack();
  if (!video) throw new Error("Tệp này không có hình.");
  if (!audio) throw new Error("Clip này không có tiếng nên không thử nghe được. Hãy chọn clip có người nói.");
  const [width, height, codec, stats, full, audioCodec, color, decodable] = await Promise.all([
    video.getDisplayWidth(), video.getDisplayHeight(), video.getCodecParameterString(), video.computePacketStats(90), input.computeDuration(), audio.getCodec(),
    video.getColorSpace(), video.canDecode()]);
  const summary = `${width}x${height}, ${stats.averagePacketRate.toFixed(0)} fps, ${codec}, màu ${color.transfer ?? "không ghi"}, tiếng ${audioCodec}, `
    + `${full.toFixed(1)} giây, ${(file.size / 1e6).toFixed(0)} MB`;
  return { video, audio, duration: Math.min(LIMIT, full), width, height, summary, decodable };
}

/** Chép nguyên gói tiếng, không giải nén, nên giọng giữ đúng như file gốc. */
async function copyAudio(clip: Clip, source: EncodedAudioPacketSource) {
  const decoderConfig = await clip.audio.getDecoderConfig() ?? undefined;
  for await (const packet of new EncodedPacketSink(clip.audio).packets()) {
    if (packet.timestamp >= clip.duration) break;
    if (packet.timestamp >= 0) await source.add(packet, { decoderConfig });
  }
  source.close();
}

async function audioSource(clip: Clip) {
  const codec = await clip.audio.getCodec();
  if (!codec || !new Mp4OutputFormat().getSupportedAudioCodecs().includes(codec)) throw new Error(`Chưa hỗ trợ kiểu tiếng ${codec ?? "này"}.`);
  return new EncodedAudioPacketSource(codec);
}

/** Tiếng 16 kHz một kênh cho bộ nghe. Dùng bộ giải mã của trang vì iOS trước bản 26 chưa có AudioDecoder. */
export async function sound(clip: Clip): Promise<Float32Array> {
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const source = await audioSource(clip);
  output.addAudioTrack(source);
  await output.start();
  await copyAudio(clip, source);
  await output.finalize();
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(output.target.buffer!);
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) decoded.getChannelData(c).forEach((v, i) => { mono[i] += v / decoded.numberOfChannels; });
  return mono;
}

export async function make(clip: Clip, captions: Word[][], progress: (value: number) => void): Promise<{ file: File; frames: number; width: number; height: number }> {
  // Cạnh dài 1920, giữ tỷ lệ gốc.
  const scale = 1920 / Math.max(clip.width, clip.height);
  const width = Math.round((clip.width * scale) / 2) * 2, height = Math.round((clip.height * scale) / 2) * 2;
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d", { alpha: false })!;
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const video = new VideoSampleSource({ codec: "avc", bitrate: 10e6, keyFrameInterval: 2 });
  const audio = await audioSource(clip);
  output.addVideoTrack(video, { frameRate: 30 });
  output.addAudioTrack(audio);
  await output.start();
  let frames = 0;
  try {
    const drawing = (async () => {
      let slot = -1;
      for await (const sample of new VideoSampleSink(clip.video).samples(0, clip.duration)) {
        // Đưa về 30 hình mỗi giây: clip 60 hình thì bỏ bớt, clip 24 hình thì giữ nguyên số hình.
        const next = Math.round(sample.timestamp * 30);
        if (next <= slot || next < 0) { sample.close(); continue; }
        slot = next;
        sample.draw(g, 0, 0, width, height);
        sample.close();
        caption(g, captions, slot / 30, width, height);
        const frame = new VideoSample(canvas, { timestamp: slot / 30, duration: 1 / 30 });
        await video.add(frame);
        frame.close();
        frames++;
        progress(Math.min(1, slot / 30 / clip.duration));
      }
      video.close();
    })();
    await Promise.all([drawing, copyAudio(clip, audio)]);
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return { file: new File([output.target.buffer!], "video-thu.mp4", { type: "video/mp4" }), frames, width, height };
}

/** Chữ hiện dần từng từ, tự nhỏ lại nếu dài. */
function caption(g: OffscreenCanvasRenderingContext2D, captions: Word[][], t: number, width: number, height: number) {
  const now = captions.find((c, i) => t >= c[0].start && t < Math.min(c.at(-1)!.end + 0.3, captions[i + 1]?.[0].start ?? Infinity));
  if (!now) return;
  const base = Math.min(width, height);
  let size = base * 0.08;
  const font = () => { g.font = `${size}px "Chu video"`; };
  font();
  const full = now.map((w) => w.text).join(" "), room = base * 0.82, wide = g.measureText(full).width;
  if (wide > room) { size *= room / wide; font(); }
  g.textBaseline = "middle";
  g.fillStyle = "#fff";
  g.shadowColor = "rgba(0,0,0,.65)";
  g.shadowBlur = size * 0.25;
  g.shadowOffsetY = size * 0.05;
  g.fillText(now.filter((w) => t >= w.start).map((w) => w.text).join(" "), (width - g.measureText(full).width) / 2, height * 0.68);
  g.shadowColor = "transparent";
}
