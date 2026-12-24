/// <reference lib="webworker" />
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import runtime from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import runtimeLoader from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import { RATE, split, timed, type Word } from "./speech";

export type ModelName = "full" | "light";
export type Reply =
  | { type: "download"; value: number }
  | { type: "loaded"; seconds: number }
  | { type: "progress"; value: number }
  | { type: "done"; seconds: number; sentences: Word[][] }
  | { type: "error"; message: string };

// Ghim đúng phiên bản đã đo.
const MODELS = {
  full: { id: "onnx-community/PhoWhisper-base-ONNX", revision: "41a94b878c46ec2ab28e0ebea0915369f0758380", size: 182.1e6 },
  light: { id: "onnx-community/whisper-base_timestamped", revision: "608c49e61301901684bc36cac8f74b95ff6b5a8e", size: 76.9e6 },
};
const say = (reply: Reply) => postMessage(reply);
env.allowLocalModels = false;
// Lấy bộ chạy mô hình từ chính trang này, không qua mạng phân phối bên ngoài.
env.useWasmCache = false;
env.backends.onnx.wasm!.wasmPaths = { wasm: new URL(runtime, location.href).href, mjs: new URL(runtimeLoader, location.href).href };

onmessage = async ({ data }: MessageEvent<{ audio: Float32Array; model: ModelName }>) => {
  try {
    const { id, revision, size } = MODELS[data.model];
    const loaded = new Map<string, number>();
    let t = performance.now();
    const listen = (await pipeline("automatic-speech-recognition", id, {
      revision, dtype: "int8", device: "wasm",
      progress_callback: (p) => {
        if (p.status !== "progress") return;
        loaded.set(p.file, p.loaded);
        say({ type: "download", value: Math.min(1, [...loaded.values()].reduce((a, b) => a + b, 0) / size) });
      },
    })) as AutomaticSpeechRecognitionPipeline;
    say({ type: "loaded", seconds: (performance.now() - t) / 1000 });
    t = performance.now();
    const pieces = split(data.audio), sentences: Word[][] = [];
    for (const [i, piece] of pieces.entries()) {
      const part = data.audio.slice(piece.start * RATE, piece.end * RATE);
      const out = await listen(part, { language: "vi", task: "transcribe", max_new_tokens: Math.ceil((piece.end - piece.start) * 9) + 12 });
      const text = (Array.isArray(out) ? out[0] : out).text.replace(/[.,!?…]+(?=\s|$)/g, "");
      if (text.trim()) sentences.push(timed(text, piece));
      say({ type: "progress", value: (i + 1) / pieces.length });
    }
    say({ type: "done", seconds: (performance.now() - t) / 1000, sentences });
  } catch (e) {
    say({ type: "error", message: (e as Error)?.message ?? String(e) });
  }
};
