/// <reference lib="webworker" />
/** Luồng riêng chạy mô hình: nghe tiếng Việt và nhận loại cảnh. Đóng luồng là trả hết bộ nhớ. */
import { CLIPVisionModelWithProjection, env, pipeline, Tensor, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import runtime from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import runtimeLoader from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import { RATE, split, timed, type Word } from "./speech.ts";

export type ModelName = "full" | "light";
export type Job = { kind: "listen"; audio: Float32Array; model: ModelName; threads: number } | { kind: "scenes"; images: Float32Array[]; labels: Float32Array; threads: number };
export type Reply = { type: "download" | "progress"; value: number } | { type: "loaded"; seconds: number } | { type: "error"; message: string }
  | { type: "done"; seconds: number; result: Word[][] | number[][] };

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
async function scenes(images: Float32Array[], labels: Float32Array, ready: () => void): Promise<number[][]> {
  const model = await CLIPVisionModelWithProjection.from_pretrained(VISION.id, { ...options(VISION), dtype: "q8" });
  ready();
  const result: number[][] = [];
  for (const [i, image] of images.entries()) {
    const vector = (await model({ pixel_values: new Tensor("float32", image, [1, 3, 224, 224]) })).image_embeds.data as Float32Array;
    const size = Math.hypot(...vector);
    const scores = Array.from({ length: labels.length / 512 }, (_, k) => vector.reduce((sum, v, j) => sum + v * labels[k * 512 + j], 0) * 100 / size);
    const top = Math.max(...scores), soft = scores.map((s) => Math.exp(s - top)), total = soft.reduce((a, b) => a + b);
    result.push(soft.map((s) => s / total));
    say({ type: "progress", value: (i + 1) / images.length });
  }
  return result;
}

onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    env.backends.onnx.wasm!.numThreads = data.threads;
    let t = performance.now();
    const ready = () => { say({ type: "loaded", seconds: (performance.now() - t) / 1000 }); t = performance.now(); };
    const result = data.kind === "listen" ? await listen(data.audio, data.model, ready) : await scenes(data.images, data.labels, ready);
    say({ type: "done", seconds: (performance.now() - t) / 1000, result });
  } catch (e) {
    say({ type: "error", message: (e as Error)?.message ?? String(e) });
  }
};
