/// <reference lib="webworker" />
/** Luồng riêng chạy mô hình: nghe tiếng Việt và nhận loại cảnh. Đóng luồng là trả hết bộ nhớ. */
import { CLIPVisionModelWithProjection, env, pipeline, Tensor, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import * as ort from "onnxruntime-web/wasm";
import runtime from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import runtimeLoader from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import { RATE, split, timed, type Word } from "./speech.ts";

export type ModelName = "full" | "light";
export type Job = { kind: "listen"; audio: Float32Array; model: ModelName; threads: number } | { kind: "scenes"; images: Uint8ClampedArray[]; labels: Float32Array; threads: number }
  | { kind: "person"; images: Uint8ClampedArray[]; side: number; model: string; threads: number }
  | { kind: "faces"; images: Uint8ClampedArray[]; width: number; height: number; model: string; threads: number };
export type Box = [number, number, number, number];
export type Reply = { type: "download" | "progress"; value: number } | { type: "loaded"; seconds: number } | { type: "error"; message: string }
  | { type: "done"; seconds: number; result: Word[][] | number[][] | (Box | null)[] | Uint8Array[] };

// Ghim đúng phiên bản đã đo.
const SPEECH = {
  full: { id: "onnx-community/PhoWhisper-base-ONNX", revision: "41a94b878c46ec2ab28e0ebea0915369f0758380", size: 182.1e6 },
  light: { id: "onnx-community/whisper-base_timestamped", revision: "608c49e61301901684bc36cac8f74b95ff6b5a8e", size: 76.9e6 },
};
const VISION = { id: "Xenova/clip-vit-base-patch32", revision: "6b7c523703ae26e39be4b03774966f8571c7f523", size: 89e6 };

const say = (reply: Reply) => postMessage(reply);
env.allowLocalModels = false;
env.useWasmCache = false; // bộ chạy mô hình lấy từ chính trang này
env.backends.onnx.wasm!.wasmPaths = { wasm: new URL(runtime, location.href).href, mjs: new URL(runtimeLoader, location.href).href };

function options(model: { revision: string; size: number }) {
  const loaded = new Map<string, number>();
  return {
    revision: model.revision, device: "wasm" as const,
    progress_callback: (p: { status: string; file?: string; loaded?: number }) => {
      if (p.status !== "progress") return;
      loaded.set(p.file!, p.loaded!);
      say({ type: "download", value: Math.min(1, [...loaded.values()].reduce((a, b) => a + b, 0) / model.size) });
    },
  };
}

async function listen(audio: Float32Array, name: ModelName, ready: () => void): Promise<Word[][]> {
  const run = (await pipeline("automatic-speech-recognition", SPEECH[name].id, { ...options(SPEECH[name]), dtype: "int8" })) as AutomaticSpeechRecognitionPipeline;
  ready();
  const pieces = split(audio), sentences: Word[][] = [];
  for (const [i, piece] of pieces.entries()) {
    const out = await run(audio.slice(piece.start * RATE, piece.end * RATE), { language: "vi", task: "transcribe", max_new_tokens: Math.ceil((piece.end - piece.start) * 9) + 12 });
    const text = (Array.isArray(out) ? out[0] : out).text.replace(/[.,!?…]+(?=\s|$)/g, "");
    if (text.trim()) sentences.push(timed(text, piece));
    say({ type: "progress", value: (i + 1) / pieces.length });
  }
  return sentences;
}

/** Xác suất từng loại cảnh cho mỗi khung hình. labels: véc-tơ mô tả các loại, 512 số mỗi loại. */
const MEAN = [0.48145466, 0.4578275, 0.40821073], STD = [0.26862954, 0.26130258, 0.27577711];
async function scenes(images: Uint8ClampedArray[], labels: Float32Array, ready: () => void): Promise<number[][]> {
  const model = await CLIPVisionModelWithProjection.from_pretrained(VISION.id, { ...options(VISION), dtype: "q8" });
  ready();
  const result: number[][] = [];
  for (const [i, px] of images.entries()) {
    const count = 224 * 224, image = new Float32Array(3 * count);
    for (let k = 0; k < count; k++) for (let c = 0; c < 3; c++) image[c * count + k] = (px[k * 4 + c] / 255 - MEAN[c]) / STD[c];
    const vector = (await model({ pixel_values: new Tensor("float32", image, [1, 3, 224, 224]) })).image_embeds.data as Float32Array;
    const size = Math.hypot(...vector);
    const scores = Array.from({ length: labels.length / 512 }, (_, k) => vector.reduce((sum, v, j) => sum + v * labels[k * 512 + j], 0) * 100 / size);
    const top = Math.max(...scores), soft = scores.map((s) => Math.exp(s - top)), total = soft.reduce((a, b) => a + b);
    result.push(soft.map((s) => s / total));
    say({ type: "progress", value: (i + 1) / images.length });
  }
  return result;
}

/** Khung mặt lớn nhất trong mỗi hình, 0..1. YuNet nhận ảnh BGR 640x640, thang 0..255. */
async function faces(images: Uint8ClampedArray[], width: number, height: number, model: string, ready: () => void): Promise<(Box | null)[]> {
  const session = await ort.InferenceSession.create(model);
  ready();
  const SIDE = 640, result: (Box | null)[] = [];
  for (const [i, px] of images.entries()) {
    const input = new Float32Array(3 * SIDE * SIDE);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) input[c * SIDE * SIDE + y * SIDE + x] = px[(y * width + x) * 4 + 2 - c];
    const out = await session.run({ input: new ort.Tensor("float32", input, [1, 3, SIDE, SIDE]) });
    let best: Box | null = null, most = 0;
    for (const step of [8, 16, 32]) {
      const [cls, obj, box] = ["cls", "obj", "bbox"].map((n) => out[`${n}_${step}`].data as Float32Array), across = SIDE / step;
      for (let k = 0; k < cls.length; k++) {
        if (Math.sqrt(Math.max(0, cls[k]) * Math.max(0, obj[k])) < 0.7) continue;
        const cx = ((k % across) + box[k * 4]) * step, cy = (Math.floor(k / across) + box[k * 4 + 1]) * step, w = Math.exp(box[k * 4 + 2]) * step, h = Math.exp(box[k * 4 + 3]) * step;
        if (w * h > most) { most = w * h; best = [(cx - w / 2) / width, (cy - h / 2) / height, (cx + w / 2) / width, (cy + h / 2) / height]; }
      }
    }
    result.push(best);
    say({ type: "progress", value: (i + 1) / images.length });
  }
  return result;
}

/** Độ phủ 0..255 của người trên từng khung. */
async function people(images: Uint8ClampedArray[], side: number, model: string, ready: () => void): Promise<Uint8Array[]> {
  const session = await ort.InferenceSession.create(model), count = side * side, result: Uint8Array[] = [];
  ready();
  for (const [i, px] of images.entries()) {
    const input = new Float32Array(3 * count);
    for (let k = 0; k < count; k++) for (let c = 0; c < 3; c++) input[c * count + k] = px[k * 4 + c] / 255;
    const out = (await session.run({ [session.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, side, side]) }))[session.outputNames[0]].data as Float32Array;
    result.push(Uint8Array.from(out, (v) => { const a = Math.min(1, Math.max(0, (v - 0.3) / 0.4)); return 255 * a * a * (3 - 2 * a); })); // làm gọn viền
    say({ type: "progress", value: (i + 1) / images.length });
  }
  return result;
}

onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    env.backends.onnx.wasm!.numThreads = data.threads;
    ort.env.wasm.numThreads = data.threads;
    ort.env.wasm.wasmPaths = env.backends.onnx.wasm!.wasmPaths;
    let t = performance.now();
    const ready = () => { say({ type: "loaded", seconds: (performance.now() - t) / 1000 }); t = performance.now(); };
    const result = data.kind === "listen" ? await listen(data.audio, data.model, ready) 
      : data.kind === "scenes" ? await scenes(data.images, data.labels, ready) : data.kind === "person" ? await people(data.images, data.side, data.model, ready) : await faces(data.images, data.width, data.height, data.model, ready);
    say({ type: "done", seconds: (performance.now() - t) / 1000, result });
  } catch (e) {
    say({ type: "error", message: (e as Error)?.message ?? String(e) });
  }
};
