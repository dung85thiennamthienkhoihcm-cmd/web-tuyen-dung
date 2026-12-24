import type { ModelName, Reply } from "./listen";
import { make, open, sound, type Clip } from "./movie";
import { captions, type Word } from "./speech";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const file = $<HTMLInputElement>("file"), start = $<HTMLButtonElement>("start"), bar = $<HTMLProgressElement>("bar"), copy = $<HTMLButtonElement>("copy");

// ---------- Nhật ký: lưu ngay từng dòng, vì khi hết bộ nhớ trình duyệt tự tải lại trang ----------
const KEY = "thu-dien-thoai";
const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { lines: string[]; doing: string } | null;
let lines: string[] = saved?.lines.slice(-40) ?? [], doing = "";
function note(line: string) {
  if (line) lines.push(line);
  localStorage.setItem(KEY, JSON.stringify({ lines, doing }));
  $("report").textContent = lines.join("\n");
}
if (saved?.doing) {
  $("last").hidden = false;
  $("last").textContent = `Lần trước trang bị đóng giữa chừng khi đang ${saved.doing}. Nhiều khả năng máy hết bộ nhớ. Hãy thử lại với bộ nghe bản nhẹ.`;
  document.querySelector<HTMLInputElement>("input[value=light]")!.checked = true;
  lines.push(`!! Trang bị đóng khi đang ${saved.doing}`);
}

async function device() {
  const yes = (v: unknown) => (v ? "có" : "không");
  const encoder = "VideoEncoder" in window && (await VideoEncoder.isConfigSupported({ codec: "avc1.640028", width: 1080, height: 1920, bitrate: 10e6, framerate: 30 }).catch(() => null))?.supported;
  const hevc = "VideoDecoder" in window && (await VideoDecoder.isConfigSupported({ codec: "hvc1.2.4.L123.B0" }).catch(() => null))?.supported;
  const gpu = await (navigator as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu?.requestAdapter().catch(() => null);
  const memory = (navigator as { deviceMemory?: number }).deviceMemory;
  note(`--- ${new Date().toLocaleString("vi-VN")}\n${navigator.userAgent}\nMàn hình ${screen.width}x${screen.height}x${devicePixelRatio}, ${navigator.hardwareConcurrency} nhân, RAM ${memory ? `từ ${memory} GB` : "không cho biết"}\n`
    + `Nén H.264: ${yes(encoder)}, đọc HEVC 10 bit: ${yes(hevc)}, AudioDecoder: ${yes("AudioDecoder" in window)}, WebGPU: ${yes(gpu)}`);
  if (!encoder) fail("Trình duyệt này không xuất được video. Hãy mở bằng Safari (iPhone) hoặc Chrome (vivo) bản mới nhất, không mở trong Zalo hay Facebook.");
}
const fail = (message: string) => { $("error").textContent = message; };

// ---------- Chọn clip ----------
let clip: Clip | null = null;
file.onchange = async () => {
  const chosen = file.files?.[0];
  if (!chosen) return;
  clip = null;
  start.disabled = true;
  fail("");
  $("info").textContent = "Đang đọc clip";
  try {
    const opened = await open(chosen);
    note(`Clip: ${opened.summary}`);
    if (!opened.decodable) throw new Error("Trình duyệt này không đọc được kiểu video này.");
    clip = opened;
    $("info").textContent = `Đã chọn: ${opened.summary}`;
    start.disabled = false;
  } catch (e) {
    $("info").textContent = "";
    report(e);
  }
};
function report(e: unknown) {
  const message = (e as Error)?.message || String(e);
  fail(message);
  note(`LỖI: ${message}`);
}

// ---------- Dựng ----------
function step(label: string) {
  doing = label;
  note("");
  bar.hidden = !label;
  bar.value = 0;
  $("stage").textContent = label ? `Đang ${label}` : "";
}

function listen(audio: Float32Array, model: ModelName): Promise<Word[][]> {
  const worker = new Worker(new URL("./listen.ts", import.meta.url), { type: "module" });
  return new Promise<Word[][]>((resolve, reject) => {
    worker.onerror = (e) => reject(new Error(e.message || "Bộ nghe không khởi động được."));
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.type === "error") reject(new Error(`Bộ nghe lỗi: ${data.message}`));
      else if (data.type === "loaded") {
        note(`Tải và mở bộ nghe (${model}): ${data.seconds.toFixed(1)} giây`);
        step("nghe lời nói");
      } else if (data.type === "done") {
        note(`Nghe: ${data.seconds.toFixed(1)} giây, ${data.sentences.flat().length} từ`);
        resolve(data.sentences);
      } else {
        bar.value = data.value;
        if (data.type === "download" && data.value > 0.99) $("stage").textContent = "Đang mở bộ nghe";
      }
    };
    worker.postMessage({ audio, model }, [audio.buffer]);
  }).finally(() => worker.terminate()); // trả lại bộ nhớ trước khi dựng hình
}

let made: File | null = null, shown = "";
start.onclick = async () => {
  if (!clip) return;
  fail("");
  start.disabled = file.disabled = true;
  $("result").hidden = true;
  const awake = await navigator.wakeLock?.request("screen").catch(() => null);
  const model = document.querySelector<HTMLInputElement>("input[name=model]:checked")!.value as ModelName;
  let left = false;
  const watch = () => { left ||= document.hidden; };
  document.addEventListener("visibilitychange", watch);
  try {
    step("lấy tiếng từ clip");
    let t = performance.now();
    const audio = await sound(clip);
    note(`Lấy tiếng: ${((performance.now() - t) / 1000).toFixed(1)} giây`);
    step("tải bộ nghe tiếng Việt");
    const sentences = await listen(audio, model);
    $("words").textContent = sentences.map((s) => s.map((w) => w.text).join(" ")).join(". ") || "Không nghe được lời nào.";
    step("dựng hình và xuất MP4");
    await document.fonts.load('80px "Chu video"', "ệ");
    t = performance.now();
    const out = await make(clip, captions(sentences), (v) => { bar.value = v; });
    const seconds = (performance.now() - t) / 1000;
    note(`Xuất ${out.width}x${out.height}: ${seconds.toFixed(1)} giây cho ${clip.duration.toFixed(1)} giây video, ${out.frames} hình, ${(out.file.size / 1e6).toFixed(0)} MB${left ? " (có lúc rời trang)" : ""}`);
    made = out.file;
    if (shown) URL.revokeObjectURL(shown);
    $<HTMLVideoElement>("video").src = shown = URL.createObjectURL(made);
    $("result").hidden = false;
    step("");
    $("stage").textContent = "Xong. Xem kết quả bên dưới.";
  } catch (e) {
    step("");
    report(e);
  }
  document.removeEventListener("visibilitychange", watch);
  await awake?.release().catch(() => {});
  start.disabled = file.disabled = false;
};

// ---------- Lưu và gửi kết quả ----------
$("save").onclick = async () => {
  if (!made) return;
  if (navigator.canShare?.({ files: [made] })) { // trên điện thoại: bảng chia sẻ có mục lưu vào thư viện
    try { return await navigator.share({ files: [made] }); } catch (e) { if ((e as Error).name === "AbortError") return; }
  }
  Object.assign(document.createElement("a"), { href: shown, download: made.name }).click();
};
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    copy.textContent = "Đã sao chép";
  } catch {
    getSelection()?.selectAllChildren($("report"));
    copy.textContent = "Đã bôi đen bên dưới, hãy sao chép";
  }
  setTimeout(() => { copy.textContent = "Sao chép kết quả"; }, 3000);
};
device();
