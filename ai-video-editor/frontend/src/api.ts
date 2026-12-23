export type Role = "presenter" | "house" | "reference";
export type AspectRatio = "9:16" | "16:9" | "1:1" | "4:5";

export interface Metadata {
  duration: number;
  width: number;
  height: number;
  fps: number | null;
  video_codec: string;
  hdr: boolean;
  has_audio: boolean;
  audio_codec: string | null;
}
export interface Asset {
  id: string;
  role: Role;
  original_name: string;
  size_bytes: number;
  status: "queued" | "processing" | "ready" | "failed";
  progress: number;
  error: string | null;
  metadata: Metadata | null;
}
export interface Project {
  id: string;
  name: string;
  aspect_ratio: AspectRatio;
  updated_at: string;
}
export type ProjectSummary = Project & { asset_count: number };
export type ProjectDetail = Project & { assets: Asset[] };
export interface Health {
  status: "ok" | "degraded";
  disk_free_bytes: number;
  max_upload_bytes: number;
  allowed_extensions: string[];
}

const OFFLINE = "Không kết nối được với ứng dụng trên máy tính. Kiểm tra xem ứng dụng còn đang chạy không.";

function detail(body: unknown): string {
  const d = (body as { detail?: unknown } | null)?.detail;
  return typeof d === "string" ? d : "Yêu cầu không hợp lệ.";
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(OFFLINE);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data ? detail(data) : OFFLINE);
  return data as T;
}

// XMLHttpRequest vì fetch chưa báo được tiến độ tải lên.
export function uploadAsset(
  projectId: string,
  role: Role,
  file: File,
  onProgress: (fraction: number) => void,
): { done: Promise<void>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const done = new Promise<void>((resolve, reject) => {
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status === 201) return resolve();
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      reject(new Error(body ? detail(body) : OFFLINE));
    };
    xhr.onerror = () => reject(new Error(OFFLINE));
    xhr.onabort = () => reject(new DOMException("Đã hủy", "AbortError"));
  });
  xhr.open("POST", `/api/projects/${projectId}/assets?${new URLSearchParams({ role, filename: file.name })}`);
  xhr.setRequestHeader("Content-Type", "application/octet-stream");
  xhr.send(file);
  return { done, abort: () => xhr.abort() };
}

export const formatBytes = (n: number) => {
  const [size, unit] = n >= 1024 ** 3 ? [n / 1024 ** 3, "GB"] : n >= 1024 ** 2 ? [n / 1024 ** 2, "MB"] : [n / 1024, "KB"];
  return `${size.toLocaleString("vi-VN", { maximumFractionDigits: 1 })} ${unit}`;
};

export const formatDuration = (s: number) => {
  const t = Math.round(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
