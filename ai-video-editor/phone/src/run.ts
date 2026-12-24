/** Gọi luồng chạy mô hình. */
import type { Job, Reply } from "./ai.ts";
import { note } from "./log.ts";

/** Máy có 8 nhân dùng 4, iPhone dùng 2: các nhân tiết kiệm pin làm chậm cả nhóm. */
const THREADS = crossOriginIsolated ? Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency / 2))) : 1;
type Request = Job extends infer J ? (J extends Job ? Omit<J, "threads"> : never) : never;

export async function run<T>(job: Request, name: string, stop: AbortSignal, progress: (kind: "download" | "progress", value: number) => void): Promise<T> {
  try {
    return await once<T>(job, name, THREADS, stop, progress);
  } catch (e) {
    if (THREADS === 1 || stop.aborted) throw e;
    note(`Nhiều nhân bị lỗi, chạy lại một nhân: ${(e as Error).message}`);
    return once<T>(job, name, 1, stop, progress);
  }
}

function once<T>(job: Request, name: string, threads: number, stop: AbortSignal, progress: (kind: "download" | "progress", value: number) => void): Promise<T> {
  const worker = new Worker(new URL("./ai.ts", import.meta.url), { type: "module" });
  return new Promise<T>((resolve, reject) => {
    stop.addEventListener("abort", () => reject(new DOMException("Đã dừng.", "AbortError")));
    worker.onerror = (e) => reject(new Error(e.message || "Không khởi động được mô hình."));
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === "error") reject(new Error(data.message));
      else if (data.type === "loaded") { note(`Tải và mở ${name}: ${data.seconds.toFixed(1)} giây`); progress("progress", 0); }
      else if (data.type === "done") { note(`Chạy ${name}: ${data.seconds.toFixed(1)} giây, ${threads} nhân`); resolve(data.result as T); }
      else progress(data.type, data.value);
    };
    worker.postMessage({ ...job, threads });
  }).finally(() => worker.terminate());
}
