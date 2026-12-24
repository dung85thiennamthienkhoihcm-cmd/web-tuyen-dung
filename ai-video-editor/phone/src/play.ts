/** Phát thử cả video: tiếng thật đã cắt làm đồng hồ, hình lấy từ thẻ video của máy nên không phải xuất trước. */
import { note } from "./log.ts";
import { track, type Clip } from "./movie.ts";
import type { Built } from "./edit.ts";
import { compose } from "./behind.ts";
import { fonts, HEIGHT, whips, WIDTH } from "./style.ts";

let context: AudioContext | null = null, players: HTMLVideoElement[] = [];
let kept: { key: string; sound: AudioBuffer } | null = null;

/** Phải gọi ngay trong lúc bấm nút: iPhone chỉ cho phát khi có thao tác của người dùng. */
export function unlock() {
  const session = (navigator as { audioSession?: { type: string } }).audioSession;
  if (session) session.type = "playback"; // vẫn có tiếng khi gạt nút im lặng
  context ??= new AudioContext();
  context.resume();
  if (!players.length) players = [0, 1].map(() => {
    const v = document.createElement("video");
    Object.assign(v, { muted: true, playsInline: true, preload: "auto" });
    v.className = "player";
    v.setAttribute("aria-hidden", "true");
    document.body.append(v);
    v.play().catch(() => {});
    return v;
  });
}

export async function play(canvas: HTMLCanvasElement, clips: Map<string, Clip>, built: Built, from: number, stop: AbortSignal, progress: (t: number) => void): Promise<void> {
  const ctx = context!, g = canvas.getContext("2d")!, { shots, style, lines, duration } = built, cuts = whips(shots, style.whip), voice = clips.get("presenter")!;
  const key = `${voice.id} ${JSON.stringify(built.spans)}`;
  await fonts(style);
  if (kept?.key !== key) kept = { key, sound: await ctx.decodeAudioData(await track(voice, built.spans)) };
  const urls = new Map([...clips].map(([id, c]) => [id, URL.createObjectURL(c.file)]));
  const holds = [-1, -1]; // mỗi thẻ video đang giữ đoạn nào
  const load = (n: number, i: number, at: number) => {
    const v = players[n], shot = shots[i], url = urls.get(shot.source)!, clip = clips.get(shot.source)!;
    holds[n] = i;
    if (v.src !== url) v.src = url;
    v.playbackRate = 1;
    v.currentTime = Math.min(Math.max(clip.first, shot.from + at - shot.start), clip.duration - 0.02);
    // iPhone chỉ nạp hình sau khi đã phát, nên phát rồi dừng ngay để có sẵn khung đầu.
    v.play().then(() => { if (holds[n] === i && i !== now) { v.pause(); v.currentTime = shot.from; } }, () => {});
  };
  let now = Math.max(0, shots.findIndex((s) => from < s.end)), frames = 0, late = 0, waits = 0, worst = 0;
  const node = ctx.createBufferSource();
  try {
    load(0, now, from);
    if (now + 1 < shots.length) load(1, now + 1, shots[now + 1].start);
    for (let i = 0; i < 40 && players[0].readyState < 2 && !stop.aborted; i++) await new Promise((r) => setTimeout(r, 50));
    if (stop.aborted) return;
    node.buffer = kept.sound;
    node.connect(ctx.destination);
    const begin = ctx.currentTime + 0.1;
    node.start(begin, from);
    let drawn = -1, told = -1;
    await new Promise<void>((done) => {
      const step = () => {
        const t = from + Math.max(0, ctx.currentTime - begin - (ctx.outputLatency || 0));
        if (stop.aborted || t >= duration) return done();
        requestAnimationFrame(step);
        while (now + 1 < shots.length && t >= shots[now].end) now++;
        let n = holds.indexOf(now);
        if (n < 0) { n = holds.indexOf(Math.min(...holds)); load(n, now, t); late++; }
        const v = players[n], other = 1 - n, shot = shots[now], want = shot.from + t - shot.start;
        if (v.paused && !v.ended) v.play().catch(() => {});
        if (holds[other] !== now + 1 && now + 1 < shots.length) load(other, now + 1, shots[now + 1].start);
        if (t - drawn < 1 / 32) return;
        drawn = t;
        const off = v.currentTime - want;
        if (!v.seeking && !v.ended) {
          if (Math.abs(off) > 0.3) v.currentTime = want + 0.1;
          else v.playbackRate = Math.min(1.15, Math.max(0.85, 1 - off * 1.5));
        }
        if (v.readyState >= 2 && !v.seeking) {
          const scale = Math.max(WIDTH / v.videoWidth, HEIGHT / v.videoHeight), w = WIDTH / scale, h = HEIGHT / scale;
          g.drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - h) / 2, w, h, 0, 0, WIDTH, HEIGHT);
          compose(g, lines, style, cuts, shot, v.currentTime, t);
          frames++;
          if (shot.source === "presenter" && t - shot.start > 0.5) worst = Math.max(worst, Math.abs(off));
        } else waits++;
        if (t - told > 0.25) progress((told = t));
      };
      step();
    });
    const span = Math.max(0.1, ctx.currentTime - begin);
    note(`Phát thử ${span.toFixed(1)} giây: ${(frames / span).toFixed(0)} khung/giây, hình lệch tiếng nhiều nhất ${worst.toFixed(2)} giây, chờ hình ${waits} lần, nạp trễ ${late} đoạn`);
  } finally {
    try { node.stop(); } catch { /* chưa kịp phát */ }
    players.forEach((v) => { v.pause(); v.removeAttribute("src"); v.load(); });
    urls.forEach((u) => URL.revokeObjectURL(u));
  }
}
