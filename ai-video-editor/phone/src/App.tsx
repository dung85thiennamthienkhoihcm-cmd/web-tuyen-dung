import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Box, ModelName } from "./ai.ts";
import { prepare } from "./behind.ts";
import { NotUnderstood, understand } from "./chat.ts";
import { device, interrupted, lines, note, recall, remember, step } from "./log.ts";
import { FACE_H, FACE_W, LIMIT, looks, make, open, portraits, sound, still, toScenes, type Clip } from "./movie.ts";
import { addTitle, apply, build, EMPTY, LONGEST_TITLE, retype, spans, toSource, type Built, type Project, type Range } from "./edit.ts";
import { LABELS, phrases, type Label, type Scene } from "./plan.ts";
import { play, unlock } from "./play.ts";
import { run } from "./run.ts";
import { silences, type Word } from "./speech.ts";
import { HEIGHT, STYLES, WIDTH, type Face, type StyleName } from "./style.ts";

const COLORS = { "": "Theo kiểu", "#ffd60a": "Vàng", "#ff9f0a": "Cam", "#5eead4": "Xanh ngọc", "#ffffff": "Trắng" };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
interface Work { label: string; value: number }
interface Saved extends Partial<Project> { faces?: Face[]; gaps?: Range[]; past?: Project[] }
interface Edits { now: Project; past: Project[]; future: Project[] }
const START: Edits = { now: EMPTY, past: [], future: [] };

export function App() {
  const [person, setPerson] = useState<Clip | null>(null);
  const [house, setHouse] = useState<Clip[]>([]);
  const [model, setModel] = useState<ModelName>(interrupted.startsWith("nghe") ? "light" : "full");
  const [edits, setEdits] = useState<Edits>(START);
  const project = edits.now, { phrases: text, choices, look } = project;
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [gaps, setGaps] = useState<Range[] | null>(null);
  const [faces, setFaces] = useState<Face[] | null>(null);
  const [work, setWork] = useState<Work | null>(null);
  const [error, setError] = useState("");
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false); // đã bấm chọn một câu
  const [answer, setAnswer] = useState<{ ok: boolean; asked: string; text: string } | null>(null);
  const [made, setMade] = useState<{ file: File; url: string } | null>(null);
  const stop = useRef<AbortController | null>(null);

  useEffect(() => {
    device().then((ok) => ok || setError("Trình duyệt này không xuất được video. Hãy mở bằng Safari (iPhone) hoặc Chrome (Android) bản mới, không mở trong Zalo hay Facebook."));
  }, []);
  useEffect(() => { if (person && text.length) remember(person.id, { ...edits.now, past: edits.past, faces: faces ?? undefined, gaps: gaps ?? undefined } satisfies Saved); }, [person, text, edits, faces, gaps]);
  // Đổi bất cứ thứ gì thì video đã xuất không còn đúng.
  useEffect(() => setMade((old) => { if (old) URL.revokeObjectURL(old.url); return null; }), [person, project, scenes, faces]);

  const length = person ? Math.min(LIMIT, person.duration) : 0;
  const clips = useMemo(() => new Map([...(person ? [["presenter", person] as const] : []), ...house.map((c) => [c.id, c] as const)]), [person, house]);
  const built = useMemo(() => build(project, scenes, faces ?? [], length), [project, scenes, faces, length]);
  const { rows } = built, view = Math.min(at, Math.max(0, built.duration - 0.04));
  /** Mọi thay đổi đi qua đây để hoàn tác được. */
  const change = (next: Project) => setEdits((e) => ({ now: next, past: [...e.past, e.now].slice(-20), future: [] }));
  const setLook = (next: Project["look"]) => change({ ...project, look: next });
  const undo = (e: Edits): Edits => (e.past.length ? { now: e.past.at(-1)!, past: e.past.slice(0, -1), future: [e.now, ...e.future] } : e);
  const redo = (e: Edits): Edits => (e.future.length ? { now: e.future[0], past: [...e.past, e.now], future: e.future.slice(1) } : e);

  // Kéo thanh trượt chỉ tính là một lần sửa, ghi khi thả tay.
  const [slide, setSlide] = useState<number | null>(null);
  const dropSlide = () => { if (slide !== null) setLook({ ...look, move: -slide - STYLES[look.style].y }); setSlide(null); };

  const canvas = useRef<HTMLCanvasElement>(null), playing = useRef<AbortController | null>(null);
  const [live, setLive] = useState(false);
  useEffect(() => () => playing.current?.abort(), [built]); // sửa gì cũng dừng phát
  useEffect(() => {
    const hide = () => { if (document.hidden) playing.current?.abort(); };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  function watchFrom(from: number, b: Built = built) {
    unlock();
    const control = new AbortController();
    // Chờ một nhịp để lần sửa vừa rồi (nếu có) dừng xong lượt phát cũ.
    setTimeout(async () => {
      playing.current?.abort();
      let ok = false;
      if (b.lines.some((l) => l.behind)) await long(async (signal) => { await prepare(person!, b, signal, (value) => setWork({ label: "tách người khỏi nền", value })); ok = true; });
      else ok = true;
      if (!ok) return;
      setLive(true);
      setError("");
      playing.current = control;
      play(canvas.current!, clips, b, from, control.signal, setAt).then(() => { if (!control.signal.aborted) setAt(0); }, (e: Error) => { note(`LỖI phát thử: ${e.message}`); setError(`Không phát thử được: ${e.message}`); })
        .finally(() => { if (playing.current === control) { playing.current = null; setLive(false); } });
    }, 50);
  }
  const halt = () => playing.current?.abort();

  /** Làm theo tin nhắn. Một ý không làm được thì không sửa gì cả. */
  function chat(asked: string) {
    try {
      const commands = understand(asked, [...text.map((p) => p.words.map((w) => w.text).join(" ")), ...project.titles.map((t) => t.text)], view, picked), replies: string[] = [];
      let next = edits, last = false, watch = false;
      for (const c of commands) {
        if (c.do === "undo" || c.do === "redo") {
          const back = (c.do === "undo" ? undo : redo)(next);
          if (back === next) throw new NotUnderstood(c.do === "undo" ? "Không còn gì để hoàn tác." : "Không có gì để làm lại.");
          next = back;
          replies.push(c.do === "undo" ? "Đã hoàn tác." : "Đã làm lại.");
        } else if (c.do === "export") { last = true; replies.push("Đang xuất video."); }
        else if (c.do === "preview") { watch = true; replies.push("Đang phát thử."); }
        else {
          const { project: now, reply } = apply(next.now, c, { scenes, faces: faces ?? [], gaps: gaps ?? [], length, at: view });
          next = { now, past: [...next.past, next.now].slice(-20), future: [] };
          replies.push(reply);
        }
      }
      setEdits(next);
      setAnswer({ ok: true, asked, text: replies.join(" ") });
      if (last) render(build(next.now, scenes, faces ?? [], length));
      else if (watch) watchFrom(0, build(next.now, scenes, faces ?? [], length));
      return true;
    } catch (e) {
      if (!(e instanceof NotUnderstood)) note(`LỖI khi nhắn: ${(e as Error).message}`);
      setAnswer({ ok: false, asked, text: e instanceof NotUnderstood ? e.message : "Có lỗi khi làm theo tin nhắn này, chưa sửa gì." });
      return false;
    }
  }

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
    setEdits({ now: { ...EMPTY, ...(old?.phrases && { phrases: old.phrases, choices: old.choices ?? {}, look: old.look ?? EMPTY.look, cuts: old.cuts ?? [], titles: old.titles ?? [] }) }, past: (old?.past ?? []).map((p) => ({ ...EMPTY, ...p })), future: [] });
    setGaps(old?.gaps ?? null);
    setAnswer(null);
    setPicked(false);
    setFaces(old?.faces ?? null);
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
    const audio = person && (!text.length || !gaps) ? (say("lấy tiếng từ clip"), await sound(person, length)) : null;
    if (audio) setGaps(silences(audio));
    if (audio && !text.length) {
      say("nghe lời nói");
      const heard = await run<Word[][]>({ kind: "listen", audio, model }, `bộ nghe (${model})`, signal,
        (kind, value) => setWork({ label: kind === "download" ? "tải bộ nghe tiếng Việt" : "nghe lời nói", value }));
      if (!heard.length) throw new Error("Không nghe được lời nào trong clip người dẫn.");
      setEdits((e) => ({ now: { ...EMPTY, look: e.now.look, phrases: phrases(heard) }, past: [], future: [] }));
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

  const render = (b: Built = built) => long(async (signal) => {
    halt();
    await prepare(person!, b, signal, (value) => setWork({ label: "tách người khỏi nền", value }));
    say("xuất video");
    const t = performance.now();
    const file = await make(clips, b.shots, b.lines, b.style, b.spans, signal, (value) => setWork({ label: "xuất video", value }));
    note(`Xuất ${b.duration.toFixed(1)} giây video, ${b.shots.length} đoạn: ${((performance.now() - t) / 1000).toFixed(1)} giây, ${(file.size / 1e6).toFixed(0)} MB`);
    setMade({ file, url: URL.createObjectURL(file) });
  });
  async function save() {
    if (navigator.canShare?.({ files: [made!.file] })) { // trên điện thoại: bảng chia sẻ có mục lưu vào thư viện
      try { return await navigator.share({ files: [made!.file] }); } catch (e) { if ((e as Error).name === "AbortError") return; }
    }
    Object.assign(document.createElement("a"), { href: made!.url, download: made!.file.name }).click();
  }

  const needs = !!person && (!text.length || !faces || !gaps || fresh.length > 0);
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
            <Preview canvas={canvas} clips={clips} built={built} at={view} idle={!work && !live} />
            <input type="range" className="seek" aria-label="Vị trí đang xem" min={0} max={built.duration} step={0.05} disabled={!!work} value={view} onChange={(e) => { halt(); setAt(Number(e.target.value)); }} />
            <button className="button quiet" disabled={!!work} onClick={() => (live ? halt() : watchFrom(view > built.duration - 0.3 ? 0 : view))}>{live ? "Dừng phát" : "Phát thử"}</button>
            <p className="length">Giây {view.toFixed(1).replace(".", ",")}. Video dài {built.duration.toFixed(1).replace(".", ",")} giây{length - built.duration > 0.05 && `, đã cắt ${(length - built.duration).toFixed(1).replace(".", ",")} giây`}</p>
            <Chat disabled={!!work} answer={answer} onSend={chat} />
            <div className="pair">
              <button className="button quiet" disabled={!!work || !edits.past.length} onClick={() => { setEdits(undo); setAnswer(null); }}>Hoàn tác</button>
              <button className="button quiet" disabled={!!work || !edits.future.length} onClick={() => { setEdits(redo); setAnswer(null); }}>Làm lại</button>
            </div>
            <button className="button quiet" disabled={!!work || !gaps} onClick={() => chat("cắt khoảng lặng")}>Cắt khoảng lặng</button>
            <label className="pick">Kiểu chữ
              <select value={look.style} disabled={!!work} onChange={(e) => setLook({ ...look, style: e.target.value as StyleName })}>
                {Object.entries(STYLES).map(([value, s]) => <option key={value} value={value}>{s.name}</option>)}
              </select>
            </label>
            <label className="pick">Độ cao của chữ
              <input type="range" min={-0.78} max={-0.12} step={0.01} disabled={!!work} value={slide ?? -(STYLES[look.style].y + look.move)} onChange={(e) => setSlide(Number(e.target.value))}
                onPointerUp={dropSlide} onKeyUp={dropSlide} onBlur={dropSlide} />
            </label>
            <small>Kéo sang phải để đưa chữ lên. Chữ tự né mặt người dẫn.</small>
            <fieldset className="colors">
              <legend>Màu từ khóa</legend>
              {Object.entries(COLORS).map(([value, name]) => (
                <label key={value}><input type="radio" name="color" checked={look.color === value} disabled={!!work} onChange={() => setLook({ ...look, color: value })} />
                  {value && <span className="dot" style={{ background: value }} />}{name}</label>
              ))}
            </fieldset>
            <h3>Chữ thêm</h3>
            {project.titles.map((t) => {
              const now = built.titles.find((b) => b.id === t.id)!, set = (next: Partial<typeof t>) => change({ ...project, titles: project.titles.map((k) => (k.id === t.id ? { ...k, ...next } : k)) });
              return (
                <div key={t.id} className="title">
                  <Line text={t.text} most={LONGEST_TITLE} label="Nội dung chữ thêm" disabled={!!work} onSave={(value) => { set({ text: value.trim() }); setAt(now.start + 0.3); }} />
                  <Seconds label="Từ giây" value={now.start} max={built.duration - 0.5} disabled={!!work} onSave={(v) => { set({ start: toSource(spans(project.cuts, length), v) }); setAt(v + 0.3); }} />
                  <Seconds label="Hiện mấy giây" value={now.length} min={0.5} max={built.duration - now.start} disabled={!!work} onSave={(v) => set({ length: v })} />
                  <label className="tick"><input type="checkbox" checked={!!t.look?.behind} disabled={!!work} onChange={(e) => { set({ look: { ...t.look, behind: e.target.checked, y: undefined } }); setAt(now.start + 0.3); }} />Nằm sau lưng người dẫn</label>
                  <button className="link" disabled={!!work} onClick={() => change({ ...project, titles: project.titles.filter((k) => k.id !== t.id) })}>Xóa chữ này</button>
                </div>
              );
            })}
            <button className="button quiet" disabled={!!work} onClick={() => { halt(); change(addTitle(project, "", Math.min(view, built.duration - 0.5), Math.min(3, built.duration - Math.min(view, built.duration - 0.5)), length)); }}>Thêm chữ ở giây {view.toFixed(1).replace(".", ",")}</button>
            <h3>Lời dẫn và hình</h3>
            <ol>
              {rows.map((row, i) => {
                const phrase = built.phrases[i], hidden = phrase.words.every((w) => w.look?.hidden), scene = scenes.find((s) => s.id === row.shots[0].scene);
                const middle = Math.min(row.end - 0.05, phrase.words.at(-1)!.start + 0.05);
                return (
                  <li key={row.id} className={view >= row.start && view < row.end ? "now" : ""}>
                    <button className="look" onClick={() => { halt(); setAt(middle); setPicked(true); }} aria-label={`Xem khung lúc ${clock(row.start)}`}>
                      {scene ? <img src={scene.thumb} alt="" /> : <span>Người dẫn</span>}<b>{clock(row.start)}</b>
                    </button>
                    <div>
                      <Line text={phrase.words.map((w) => w.text).join(" ")} label="Chữ trên hình" disabled={!!work} onSave={(value) => { change(retype(project, phrase.id, value, length)); setAt(middle); }} />
                      <select aria-label="Hình cho câu này" disabled={!!work} value={choices[row.id] ?? ""} onChange={(e) => {
                        const { [row.id]: _, ...rest } = choices;
                        change({ ...project, choices: e.target.value ? { ...rest, [row.id]: e.target.value } : rest });
                        setAt(middle);
                      }}>
                        <option value="">Tự chọn: {scene ? LABELS[scene.label].toLowerCase() : "người dẫn"}</option>
                        <option value="presenter">Người dẫn</option>
                        {scenes.map((s, n) => <option key={s.id} value={s.id}>Cảnh {n + 1}: {LABELS[s.label]}</option>)}
                      </select>
                      <small>{row.reason}.</small>
                      {hidden && <button className="link" disabled={!!work} onClick={() => change({ ...project, phrases: text.map((p) => (p.id === row.id ? { ...p, words: p.words.map((w) => ({ ...w, look: { ...w.look, hidden: undefined } })) } : p)) })}>Chữ đang ẩn, hiện lại</button>}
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
            ) : <button className="button" disabled={!!work} onClick={() => render()}>Xuất MP4 Full HD</button>}
          </section>
        </>
      )}

      <Install />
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

function Chat({ disabled, answer, onSend }: { disabled: boolean; answer: { ok: boolean; asked: string; text: string } | null; onSend: (text: string) => boolean }) {
  const [draft, setDraft] = useState("");
  return (
    <form className="chat" onSubmit={(e) => { e.preventDefault(); if (draft.trim() && onSend(draft.trim())) setDraft(""); }}>
      <label htmlFor="chat">Nhắn để sửa</label>
      <div>
        <input id="chat" type="text" enterKeyHint="send" autoComplete="off" placeholder="chữ giá màu vàng, to lên" disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button className="button" disabled={disabled || !draft.trim()}>Gửi</button>
      </div>
      {answer ? <p role="status" className={answer.ok ? "" : "error"}><q>{answer.asked}</q> {answer.text}</p>
        : <small>Ví dụ: "đoạn nói về bếp chèn cảnh bếp", "cắt từ giây 5 đến giây 8", "chuyển cảnh cắt thẳng".</small>}
    </form>
  );
}

function Seconds({ label, value, min = 0, max, disabled, onSave }: { label: string; value: number; min?: number; max: number; disabled: boolean; onSave: (value: number) => void }) {
  const shown = value.toFixed(1).replace(".", ","), [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const save = () => {
    const v = Number(draft.replace(",", "."));
    if (draft === shown) return;
    if (!draft.trim() || !Number.isFinite(v)) return setDraft(shown);
    const next = Math.min(max, Math.max(min, v));
    setDraft(next.toFixed(1).replace(".", ","));
    onSave(next);
  };
  return <label>{label}<input type="text" inputMode="decimal" disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save} /></label>;
}

function Line({ text, label, most, disabled, onSave }: { text: string; label: string; most?: number; disabled: boolean; onSave: (text: string) => void }) {
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  return <textarea aria-label={label} placeholder={label} maxLength={most} rows={2} disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value)}
    onBlur={() => { if (!draft.trim()) setDraft(text); else if (draft.trim() !== text) onSave(draft); }} />;
}

/** Khung hình đang chọn, vẽ bằng chính mã xuất video. */
function Preview({ canvas, clips, built, at, idle }: { canvas: RefObject<HTMLCanvasElement | null>; clips: Map<string, Clip>; built: Built; at: number; idle: boolean }) {
  const queue = useRef(Promise.resolve());
  const [error, setError] = useState("");
  useEffect(() => {
    if (!idle) return;
    let old = false;
    // Vẽ lần lượt, bỏ qua yêu cầu đã cũ, để không mở nhiều bộ giải mã cùng lúc.
    queue.current = queue.current.then(async () => {
      if (old || !canvas.current) return;
      const voice = clips.get("presenter");
      if (voice) await prepare(voice, built, new AbortController().signal, () => {}, at);
      if (old) return;
      await still(canvas.current.getContext("2d")!, clips, built.shots, built.lines, built.style, at);
      setError("");
    }).catch((e: Error) => setError(e.message));
    return () => { old = true; };
  }, [canvas, clips, built, at, idle]);
  return (
    <>
      <canvas ref={canvas} width={WIDTH} height={HEIGHT} role="img" aria-label={`Khung hình lúc ${clock(at)}`} />
      {error && <p role="alert" className="error">{error}</p>}
    </>
  );
}

interface Prompt extends Event { prompt: () => Promise<unknown> }
/** Mời đưa trang ra màn hình chính. Android cài bằng một nút, iPhone phải làm bằng tay trong Safari. */
function Install() {
  const [offer, setOffer] = useState<Prompt | null>(null), [done, setDone] = useState(() => matchMedia("(display-mode: standalone)").matches);
  useEffect(() => {
    const ask = (e: Event) => { e.preventDefault(); setOffer(e as Prompt); }, ok = () => setDone(true);
    addEventListener("beforeinstallprompt", ask);
    addEventListener("appinstalled", ok);
    return () => { removeEventListener("beforeinstallprompt", ask); removeEventListener("appinstalled", ok); };
  }, []);
  if (done) return null;
  return (
    <details className="log">
      <summary>Đưa ra màn hình chính</summary>
      {offer ? <button className="button quiet" onClick={() => { offer.prompt(); setOffer(null); }}>Cài ra màn hình chính</button>
        : <p>iPhone: trong Safari, bấm nút Chia sẻ rồi chọn Thêm vào MH chính. Android: trong Chrome, mở menu ba chấm rồi chọn Thêm vào màn hình chính.</p>}
      <p>Trên iPhone, ứng dụng ngoài màn hình chính lưu riêng với Safari, nên lần đầu phải tải lại bộ nghe và chưa có các chỉnh sửa cũ.</p>
    </details>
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
