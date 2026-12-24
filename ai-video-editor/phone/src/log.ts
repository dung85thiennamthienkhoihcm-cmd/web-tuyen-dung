/** Nhật ký thông số máy, lưu ngay từng dòng: khi hết bộ nhớ, trình duyệt tự tải lại trang. Không ghi lời nói hay tên tệp. */
const KEY = "nhat-ky";
const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as { lines: string[]; doing: string } | null;
export const lines: string[] = saved?.lines.slice(-60) ?? [];
export const interrupted = saved?.doing ?? "";
let doing = "";
const save = () => localStorage.setItem(KEY, JSON.stringify({ lines, doing }));
export const note = (line: string) => { lines.push(line); save(); };
export const step = (label: string) => { doing = label; save(); };
if (interrupted) note(`!! Trang bị đóng khi đang ${interrupted}`);

export async function device() {
  const yes = (v: unknown) => (v ? "có" : "không");
  const encoder = "VideoEncoder" in window && (await VideoEncoder.isConfigSupported({ codec: "avc1.640028", width: 1080, height: 1920, bitrate: 10e6, framerate: 30 }).catch(() => null))?.supported;
  note(`--- ${new Date().toLocaleString("vi-VN")}\n${navigator.userAgent}\n${navigator.hardwareConcurrency} nhân, nhiều nhân: ${yes(crossOriginIsolated)}, nén H.264: ${yes(encoder)}`);
  return !!encoder;
}

/** Nhớ kết quả phân tích theo clip. Đầy bộ nhớ thì thôi, chỉ mất phần nhớ. */
export const remember = (key: string, value: unknown) => { try { localStorage.setItem(`clip:${key}`, JSON.stringify(value)); } catch { /* hết chỗ */ } };
export const recall = <T,>(key: string): T | null => { try { return JSON.parse(localStorage.getItem(`clip:${key}`) ?? "null"); } catch { return null; } };
