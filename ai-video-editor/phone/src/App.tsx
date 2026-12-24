import { useEffect, useMemo, useRef, useState } from "react";
import type { Box, ModelName } from "./ai.ts";
import { device, interrupted, lines, note, recall, remember, step } from "./log.ts";
import { FACE_H, FACE_W, LIMIT, looks, make, open, portraits, sound, still, toScenes, type Clip } from "./movie.ts";
import { LABELS, phrases, plan, rewrite, type Label, type Phrase, type Scene } from "./plan.ts";
import { run } from "./run.ts";
import type { Word } from "./speech.ts";
import { arrange, HEIGHT, STYLES, WIDTH, type Face, type Line as Caption, type Style, type StyleName } from "./style.ts";

const COLORS = { "": "Theo kiểu", "#ffd60a": "Vàng", "#ff9f0a": "Cam", "#5eead4": "Xanh ngọc", "#ffffff": "Trắng" };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
interface Work { label: string; value: number }
interface Saved { phrases: Phrase[]; choices: Record<string, string>; faces?: Face[]; look?: Look }
interface Look { style: StyleName; color: string; move: number }

export function App() {
  const [person, setPerson] = useState<Clip | null>(null);
  const [house, setHouse] = useState<Clip[]>([]);
  const [model, setModel] = useState<ModelName>(interrupted.startsWith("nghe") ? "light" : "full");
  const [text, setText] = useState<Phrase[]>([]);
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [faces, setFaces] = useState<Face[] | null>(null);
  const [look, setLook] = useState<Look>({ style: "m1", color: "", move: 0 });
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState("");
  const [at, setAt] = useState(0);
  const [made, setMade] = useState<{ file: File; url: string } | null>(null);
  const stop = useRef<AbortController | null>(null);

  useEffect(() => {
    device().then((ok) => ok || setError("Trình duyệt này không xuất được video. Hãy mở bằng Safari (iPhone) hoặc Chrome (Android) bản mới, không mở trong Zalo hay Facebook."));
  }, []);
  useEffect(() => { if (person && text.length) remember(person.id, { phrases: text, choices, faces: faces ?? undefined, look } satisfies Saved); }, [person, text, choices, faces, look]);
  // Đổi bất cứ thứ gì thì video đã xuất không còn đúng.
  useEffect(() => setMade((old) => { if (old) URL.revokeObjectURL(old.url); return null; }), [person, text, scenes, choices, faces, look]);

  const length = person ? Math.min(LIMIT, person.duration) : 0;
  const clips = useMemo(() => new Map([...(person ? [["presenter", person] as const] : []), ...house.map((c) => [c.id, c] as const)]), [person, house]);
  const rows = useMemo(() => plan(text, scenes, choices, length), [text, scenes, choices, length]);
  const shots = useMemo(() => rows.flatMap((r) => r.shots), [rows]);
  const style = useMemo<Style>(() => {
    const base = STYLES[look.style];
    return look.color ? { ...base, accent: { ...base.accent, color: look.color } } : base;
  }, [look]);
  const subtitles = useMemo(() => arrange(text.map((p) => p.words), shots, faces ?? [], style, look.move), [text, shots, faces, style, look.move]);

  /** Chạy một việc dài: giữ màn hình sáng, cho dừng, báo lỗi rõ ràng. */
  async function long(task: (signal: AbortSignal) => Promise<void>) {
    stop.current = new AbortController();
    setError("");
    const awake = await navigator.wakeLock?.request("screen").catch(() => null);
    try {
      await task(stop.current.signal);
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        const message = (e as Error).message || String(e);
        note(`LỖI: ${message}`);
        setError(message);
      }
    }
    step("");
    setWork(null);
    await awake?.release().catch(() => {});
  }
  const say = (label: string, value = 0) => { step(label); setWork({ label, value }); };

  const pickPerson = (file?: File) => file && long(async () => {
    say("đọc clip người dẫn");
    const clip = await open(file);
    note(`Người dẫn: ${clip.summary}`);
    if (!clip.audio) throw new Error("Clip người dẫn không có tiếng. Hãy chọn clip bạn đang nói.");
    const old = recall<Saved>(clip.id);
    setPerson(clip);
    setText(old?.phrases ?? []);
    setChoices(old?.choices ?? {});
    setFaces(old?.faces ?? null);
    if (old?.look) setLook(old.look);
    setAt(0);
  });
  const pickHouse = (files: File[]) => files.length && long(async () => {
    const known = new Set(house.map((c) => c.id));
    for (const file of files) {
      say(`đọc clip nhà ${file.name}`);
      const clip = await open(file);
      if (known.has(clip.id)) continue;
      known.add(clip.id);
      note(`Clip nhà: ${clip.summary}`);
      setHouse((all) => [...all, clip]);
      const old = recall<Scene[]>(clip.id);
      if (old) setScenes((all) => [...all, ...old]);
    }
  });
  const fresh = house.filter((c) => !scenes.some((s) => s.clip === c.id));

  const analyse = () => long(async (signal) => {
    if (person && !text.length) {
      say("lấy tiếng từ clip");
      const audio = await sound(person, length);
      say("nghe lời nói");
      const heard = await run<Word[][]>({ kind: "listen", audio, model }, `bộ nghe (${model})`, signal,
        (kind, value) => setWork({ label: kind === "download" ? "tải bộ nghe tiếng Việt" : "nghe lời nói", value }));
      if (!heard.length) throw new Error("Không nghe được lời nào trong clip người dẫn.");
      setText(phrases(heard));
      setChoices({});
    }
    if (person && !faces) {
      say("tìm khuôn mặt");
      const shotsOf = await portraits(person, length);
      const boxes = await run<(Box | null)[]>({ kind: "faces", images: shotsOf.map((s) => s.image), width: FACE_W, height: FACE_H, model: new URL("./tim-mat.onnx", location.href).href }, "bộ tìm mặt", signal,
        (_, value) => setWork({ label: "tìm khuôn mặt", value }));
      setFaces(boxes.flatMap((box, i) => (box ? [{ time: shotsOf[i].time, box }] : [])));
    }
    if (fresh.length) {
      const labels = new Float32Array(await (await fetch("./loai-canh.bin")).arrayBuffer());
      const all = [];
      const t = performance.now();
      for (const [i, clip] of fresh.entries()) {
        say("xem các clip nhà", i / fresh.length);
        if (signal.aborted) throw new DOMException("", "AbortError");
        all.push({ clip, frames: await looks(clip) });
      }
      note(`Lấy khung ${fresh.length} clip nhà: ${((performance.now() - t) / 1000).toFixed(1)} giây`);
      const chances = await run<number[][]>({ kind: "scenes", images: all.flatMap((a) => a.frames.map((f) => f.image)), labels }, "bộ nhận cảnh", signal,
        (kind, value) => setWork({ label: kind === "download" ? "tải bộ nhận cảnh" : "nhận loại cảnh", value }));
      let from = 0;
      const found: Scene[] = [];
      for (const { clip, frames } of all) {
        const list = await toScenes(clip, frames, chances.slice(from, (from += frames.length)));
        remember(clip.id, list);
        found.push(...list);
      }
      setScenes((old) => [...old, ...found]);
    }
  });
  const relabel = (scene: Scene, label: Label) => setScenes((all) => {
    const next = all.map((s) => (s.id === scene.id ? { ...s, label, sure: true } : s));
    remember(scene.clip, next.filter((s) => s.clip === scene.clip));
    return next;
  });
  const removeClip = (id: string) => {
    setHouse((all) => all.filter((c) => c.id !== id));
    setScenes((all) => all.filter((s) => s.clip !== id));
  };

  const render = () => long(async (signal) => {
    say("xuất video");
    const t = performance.now();
    const file = await make(clips, shots, subtitles, style, signal, (value) => setWork({ label: "xuất video", value }));
    note(`Xuất ${length.toFixed(1)} giây video, ${shots.length} đoạn: ${((performance.now() - t) / 1000).toFixed(1)} giây, ${(file.size / 1e6).toFixed(0)} MB`);
    setMade({ file, url: URL.createObjectURL(file) });
  });
  async function save() {
    if (navigator.canShare?.({ files: [made!.file] })) { // trên điện thoại: bảng chia sẻ có mục lưu vào thư viện
      try { return await navigator.share({ files: [made!.file] }); } catch (e) { if ((e as Error).name === "AbortError") return; }
    }
    Object.assign(document.createElement("a"), { href: made!.url, download: made!.file.name }).click();
  }

  const needs = !!person && (!text.length || !faces || fresh.length > 0);
  return (
    <main>
      <h1>Dựng video nhà đất</h1>
      <p>Mọi việc chạy ngay trên điện thoại, video không rời khỏi máy. Giữ trang này mở khi đang chạy.</p>
      {interrupted && <p className="note">Lần trước trang bị đóng khi đang {interrupted}, có thể do máy hết bộ nhớ. Chọn lại đúng các clip đó, phần đã phân tích vẫn còn.</p>}
      {error && <p role="alert" className="error">{error}</p>}

      <section>
        <h2>1. Chọn clip</h2>
        <label className={`button ${person ? "quiet" : ""}`}>{person ? "Đổi clip người dẫn" : "Clip người dẫn"}
          <input type="file" accept="video/*" disabled={!!work} onChange={(e) => { pickPerson(e.target.files?.[0]); e.target.value = ""; }} /></label>
        {person && <p>Lời dẫn dài {clock(person.duration)}.{person.duration > LIMIT && ` Chỉ dùng ${LIMIT} giây đầu.`}</p>}
        <label className={`button ${house.length ? "quiet" : ""}`}>{house.length ? "Thêm clip căn nhà" : "Các clip căn nhà"}
          <input type="file" accept="video/*" multiple disabled={!!work} onChange={(e) => { pickHouse([...(e.target.files ?? [])]); e.target.value = ""; }} /></label>
        {house.length > 0 && <p>Đã chọn {house.length} clip nhà.</p>}
        {needs && (
          <>
            {!text.length && (
              <details open={model === "light"}>
                <summary>Bộ nghe tiếng Việt: {model === "full" ? "đầy đủ" : "nhẹ"}</summary>
                {([["full", "Đầy đủ (182 MB), nghe đúng hơn"], ["light", "Nhẹ (77 MB), sai nhiều hơn, dành cho máy không chạy nổi bản đầy đủ"]] as const).map(([value, label]) => (
                  <label key={value} className="option"><input type="radio" name="model" checked={model === value} onChange={() => setModel(value)} />{label}</label>
                ))}
              </details>
            )}
            <button className="button" disabled={!!work} onClick={analyse}>{text.length ? "Phân tích phần còn lại" : "Nghe và ghép cảnh"}</button>
            {!text.length && <p>Lần đầu cần tải tới 270 MB, nên dùng Wi-Fi.</p>}
          </>
        )}
      </section>

      {rows.length > 0 && person && (
        <>
          <section>
            <h2>2. Xem và sửa</h2>
            <Preview clips={clips} shots={shots} subtitles={subtitles} style={style} at={at} idle={!work} />
            <label className="pick">Kiểu chữ
              <select value={look.style} disabled={!!work} onChange={(e) => setLook({ ...look, style: e.target.value as StyleName })}>
                {Object.entries(STYLES).map(([value, s]) => <option key={value} value={value}>{s.name}</option>)}
              </select>
            </label>
            <label className="pick">Độ cao của chữ
              <input type="range" min={-0.3} max={0.3} step={0.02} disabled={!!work} value={-look.move} onChange={(e) => setLook({ ...look, move: -Number(e.target.value) })} />
            </label>
            <small>Kéo sang phải để đưa chữ lên. Chữ tự né mặt người dẫn.</small>
            <fieldset className="colors">
              <legend>Màu từ khóa</legend>
              {Object.entries(COLORS).map(([value, name]) => (
                <label key={value}><input type="radio" name="color" checked={look.color === value} disabled={!!work} onChange={() => setLook({ ...look, color: value })} />
                  {value && <span className="dot" style={{ background: value }} />}{name}</label>
              ))}
            </fieldset>
            <ol>
              {rows.map((row, i) => {
                const phrase = text[i], scene = scenes.find((s) => s.id === row.shots[0].scene);
                const middle = Math.min(row.end - 0.05, phrase.words.at(-1)!.start + 0.05);
                return (
                  <li key={row.id} className={at >= row.start && at < row.end ? "now" : ""}>
                    <button className="look" onClick={() => setAt(middle)} aria-label={`Xem khung lúc ${clock(row.start)}`}>
                      {scene ? <img src={scene.thumb} alt="" /> : <span>Người dẫn</span>}<b>{clock(row.start)}</b>
                    </button>
                    <div>
                      <Line phrase={phrase} disabled={!!work} onSave={(value) => { setText((all) => all.map((p) => (p.id === phrase.id ? rewrite(p, value) : p))); setAt(middle); }} />
                      <select aria-label="Hình cho câu này" disabled={!!work} value={choices[row.id] ?? ""} onChange={(e) => {
                        const { [row.id]: _, ...rest } = choices;
                        setChoices(e.target.value ? { ...rest, [row.id]: e.target.value } : rest);
                        setAt(middle);
                      }}>
                        <option value="">Tự chọn: {scene ? LABELS[scene.label].toLowerCase() : "người dẫn"}</option>
                        <option value="presenter">Người dẫn</option>
                        {scenes.map((s, n) => <option key={s.id} value={s.id}>Cảnh {n + 1}: {LABELS[s.label]}</option>)}
                      </select>
                      <small>{row.reason}.</small>
                    </div>
                  </li>
                );
              })}
            </ol>
          </section>

          {scenes.length > 0 && (
            <section>
              <h2>Cảnh trong clip nhà</h2>
              <p>Máy đoán loại cảnh. Chỗ nào sai thì chọn lại, hình sẽ tự ghép lại theo.</p>
              <ul className="scenes">
                {scenes.map((s, n) => (
                  <li key={s.id}>
                    <img src={s.thumb} alt={`Cảnh ${n + 1}`} />
                    <span>Cảnh {n + 1}, {(s.end - s.start).toFixed(1).replace(".", ",")} giây{!s.sure && <em>Chưa chắc</em>}</span>
                    <select aria-label={`Loại cảnh ${n + 1}`} disabled={!!work} value={s.label} onChange={(e) => relabel(s, e.target.value as Label)}>
                      {Object.entries(LABELS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                    </select>
                    {scenes.findIndex((x) => x.clip === s.clip) === n && <button className="link" disabled={!!work} onClick={() => removeClip(s.clip)}>Bỏ clip này</button>}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h2>3. Xuất video</h2>
            {made ? (
              <>
                <video src={made.url} controls playsInline />
                <button className="button" onClick={save}>Lưu video</button>
              </>
            ) : <button className="button" disabled={!!work} onClick={render}>Xuất MP4 Full HD</button>}
          </section>
        </>
      )}

      <details className="log">
        <summary>Thông số chạy máy</summary>
        <p>Gửi phần này cho tôi khi gặp lỗi. Không có video hay lời nói.</p>
        <CopyLog />
      </details>
      {work && (
        <div className="work" role="status">
          <span>Đang {work.label}{work.value > 0 && ` ${Math.round(work.value * 100)}%`}</span>
          <button className="link" onClick={() => stop.current?.abort()}>Dừng</button>
          <progress max={1} value={work.value} aria-label="Tiến độ" />
        </div>
      )}
    </main>
  );
}

function Line({ phrase, disabled, onSave }: { phrase: Phrase; disabled: boolean; onSave: (text: string) => void }) {
  const text = phrase.words.map((w) => w.text).join(" ");
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  return <textarea aria-label="Chữ trên hình" rows={2} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)}
    onBlur={() => { if (!draft.trim()) setDraft(text); else if (draft.trim() !== text) onSave(draft); }} />;
}

/** Khung hình đang chọn, vẽ bằng chính mã xuất video. */
function Preview({ clips, shots, subtitles, style, at, idle }: { clips: Map<string, Clip>; shots: ReturnType<typeof plan>[number]["shots"]; subtitles: Caption[]; style: Style; at: number; idle: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null), queue = useRef(Promise.resolve());
  const [error, setError] = useState("");
  useEffect(() => {
    if (!idle) return;
    let old = false;
    // Vẽ lần lượt, bỏ qua yêu cầu đã cũ, để không mở nhiều bộ giải mã cùng lúc.
    queue.current = queue.current.then(async () => {
      if (old || !canvas.current) return;
      await still(canvas.current.getContext("2d")!, clips, shots, subtitles, style, at);
      setError("");
    }).catch((e: Error) => setError(e.message));
    return () => { old = true; };
  }, [clips, shots, subtitles, style, at, idle]);
  return (
    <>
      <canvas ref={canvas} width={WIDTH} height={HEIGHT} role="img" aria-label={`Khung hình lúc ${clock(at)}`} />
      {error && <p role="alert" className="error">{error}</p>}
    </>
  );
}

function CopyLog() {
  const [done, setDone] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  return (
    <>
      <button className="button quiet" onClick={() => navigator.clipboard.writeText(lines.join("\n")).then(() => setDone(true), () => getSelection()?.selectAllChildren(box.current!))}>
        {done ? "Đã sao chép" : "Sao chép thông số"}</button>
      <pre ref={box}>{lines.join("\n")}</pre>
    </>
  );
}
