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
  content_status: "queued" | "processing" | "ready" | "failed" | null;
  content_stage: string;
  content_progress: number;
  content_error: string | null;
  content: Transcript | SceneList | null;
}
export type SpeechModel = "accurate" | "light";
export interface Transcript {
  kind: "transcript";
  phrases: { id: string; edited: boolean; words: { text: string; start: number; end: number; probability: number }[] }[];
  silences: { start: number; end: number }[];
}
export interface Scene {
  id: string;
  start: number;
  end: number;
  label: string;
  guess: string;
  confidence: number;
  quality: number;
  edited: boolean;
}
export interface SceneList {
  kind: "scenes";
  scenes: Scene[];
}
export interface Shot {
  source: string;
  scene_id: string | null;
  start: number;
  end: number;
  source_start: number;
}
export interface PlanItem {
  phrase_id: string;
  start: number;
  end: number;
  text: string;
  unsure: boolean;
  topic: string;
  topic_name: string;
  choice: string | null;
  reason: string;
  shots: Shot[];
}
export interface Plan {
  items: PlanItem[];
  silences: { start: number; end: number }[];
}
export interface SceneLabels {
  labels: Record<string, string>;
  unsure_below: number;
}
export interface Project {
  id: string;
  name: string;
  aspect_ratio: AspectRatio;
  style_id: string | null;
  speech_model: SpeechModel;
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

export interface Attr<T> {
  value: T;
  confidence: number;
  source: "measured" | "estimated" | "user";
}
export type AnimationKind =
  | "none" | "fade" | "scale_up" | "scale_down" | "slide_up" | "slide_down" | "slide_left" | "slide_right" | "blur";
export interface TextAnimation {
  kind: AnimationKind;
  duration: number;
  easing: "linear" | "ease_out" | "ease_in";
}
export interface Range {
  low: number;
  high: number;
}
export interface Sample {
  text: string;
  word: string;
  start: number;
  end: number;
  box: [number, number, number, number];
  frame: string | null;
}
export interface TextStyle {
  id: string;
  name: string;
  font: Attr<string>;
  weight: Attr<number>;
  size: Attr<number>;
  tracking: Attr<number>;
  line_height: Attr<number>;
  letter_case: Attr<"upper" | "title" | "lower" | "mixed">;
  color: Attr<string>;
  gradient: Attr<{ direction: "horizontal" | "vertical"; start: string; end: string } | null>;
  stroke: Attr<{ color: string; width: number } | null>;
  shadow: Attr<number>;
  x: Attr<number>;
  y: Attr<number>;
  align: Attr<"left" | "center" | "right">;
  rotation: Attr<number>;
  layer: Attr<"front" | "behind_person">;
  reveal: Attr<"line" | "word">;
  animation_in: Attr<TextAnimation>;
  animation_out: Attr<TextAnimation>;
  duration: Attr<Range>;
  words: Attr<Range>;
  screen_time: number;
  samples: Sample[];
}
export interface StyleDNA {
  duration: number;
  aspect_ratio: number;
  text_styles: TextStyle[];
  text_colors: Attr<string[]>;
  background_colors: Attr<string[]>;
  cuts: number[];
  shot_length: Attr<Range>;
  average_shot: Attr<number>;
  transitions: Attr<{ kind: "cut" | "blur" | "flash" | "fade_black"; count: number; share: number; duration: number }[]>;
  text_coverage: Attr<number>;
  loudness: Attr<number | null>;
  notes: string[];
}
export interface StyleSummary {
  id: string;
  name: string;
  source_asset_id: string | null;
  source_name: string;
  status: Asset["status"];
  stage: string;
  progress: number;
  error: string | null;
  updated_at: string;
}
export type Style = StyleSummary & { dna: StyleDNA | null };
export interface FontInfo {
  id: string;
  family: string;
  category: "sans" | "serif" | "script" | "display";
  italic: boolean;
  weights: number[];
}

export type TransitionKind = "cut" | "blur" | "flash" | "fade_black";
export interface Clip {
  id: string;
  source: string;
  scene_id: string | null;
  start: number;
  end: number;
  source_start: number;
  transition: TransitionKind;
  zoom: number;
}
export interface TextItem {
  id: string;
  start: number;
  end: number;
  words: { text: string; start: number; end: number; style: string | null }[];
  style: string;
  x: number;
  y: number;
  scale: number;
  layer: "front" | "behind_person";
}
export interface Timeline {
  width: number;
  height: number;
  duration: number;
  presenter: string;
  clips: Clip[];
  texts: TextItem[];
  styles: TextStyle[];
}
export interface Render {
  id: string;
  kind: "build" | "preview" | "export";
  status: Asset["status"];
  stage: string;
  progress: number;
  error: string | null;
  version: number | null;
  size_bytes: number | null;
  created_at: string;
}
export interface Message {
  id: number;
  role: "user" | "app";
  text: string;
  status: "done" | "pending" | "refused" | "dropped";
}
export interface TimelineState {
  messages: Message[];
  timeline: Timeline | null;
  version: number | null;
  undo: string | null;
  redo: string | null;
  renders: Render[];
}
export type EditOp =
  | { op: "edit_text"; id: string; text?: string; start?: number; end?: number; style?: string; x?: number; y?: number; scale?: number; layer?: TextItem["layer"] }
  | { op: "add_text"; text: string; start: number; end: number }
  | { op: "delete_text"; id: string }
  | { op: "set_clip"; id: string; choice: string }
  | { op: "set_transition"; id: string; kind: TransitionKind }
  | { op: "move_cut"; id: string; start: number }
  | { op: "split_clip"; at: number };
