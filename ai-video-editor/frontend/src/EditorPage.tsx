import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Alert } from "./Alert";
import { api, formatBytes, type Clip, type EditOp, type ProjectDetail, type Render, type SceneLabels, type SceneList, type TextItem, type Timeline, type TimelineState, type TransitionKind } from "./api";
import { Chat } from "./Chat";
import { Progress } from "./Progress";

const time = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const TRANSITIONS: Record<TransitionKind, string> = { cut: "Cắt thẳng", blur: "Lia nhòe", flash: "Chớp sáng", fade_black: "Tối dần" };
const busy = (r?: Render) => r?.status === "queued" || r?.status === "processing";
const sentence = (t: TextItem) => t.words.map((w) => w.text).join(" ");
type Selection = { kind: "clip" | "text"; id: string } | null;

export function EditorPage({ id }: { id: string }) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [labels, setLabels] = useState<SceneLabels | null>(null);
  const [state, setState] = useState<TimelineState | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Selection>(null);
  const [now, setNow] = useState(0);
  const [sending, setSending] = useState(false);
  const url = `/projects/${id}`;

  const load = useCallback(() => api<TimelineState>(`${url}/timeline`).then(setState, (e: Error) => setError(e.message)), [url]);
  useEffect(() => {
    load();
    Promise.all([api<ProjectDetail>(url), api<SceneLabels>("/scene-labels")])
      .then(([p, l]) => { setProject(p); setLabels(l); }, (e: Error) => setError(e.message));
  }, [load, url]);
  const working = state?.renders.some(busy);
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [working, load]);

  /** Gửi một thay đổi; lỗi thì báo và lấy lại bản đang lưu. */
  async function send(path: string, body?: unknown, method = "POST") {
    setSending(true);
    let ok = true;
    try {
      const next = await api<TimelineState | undefined>(path, method, body);
      if (next) setState(next);
      else await load();
      setError("");
    } catch (e) {
      ok = false;
      await load();
      setError((e as Error).message);
    }
    setSending(false);
    return ok;
  }
  const edit = (op: EditOp) => send(`${url}/timeline/edit`, { version: state!.version, edit: op });
  const step = (direction: "undo" | "redo") => send(`${url}/timeline/${direction}`);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || (e.target as HTMLElement).matches("input:not([type=range]), textarea")) return;
      e.preventDefault();
      if (!sending && (e.shiftKey ? state?.redo : state?.undo)) step(e.shiftKey ? "redo" : "undo");
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  const back = <a href={`#/du-an/${id}`} className="text-sm font-medium text-teal-800 hover:underline">Về dự án</a>;
  if (!project || !state || !labels) return <>{back}{error && <div className="mt-3"><Alert>{error}</Alert></div>}</>;

  const timeline = state.timeline;
  const last = (kind: Render["kind"]) => state.renders.find((r) => r.kind === kind);
  const building = last("build"), preview = last("preview");
  const exports = state.renders.filter((r) => r.kind === "export");
  const clip = selected?.kind === "clip" ? timeline?.clips.find((c) => c.id === selected.id) : undefined;
  const text = selected?.kind === "text" ? timeline?.texts.find((t) => t.id === selected.id) : undefined;
  return (
    <>
      {back}
      <div className="mt-2 mb-6 flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 text-2xl font-bold break-words">Dựng video: {project.name}</h1>
        {timeline && (
          <div className="flex gap-1">
            <button className="btn-quiet" disabled={!state.undo || sending} title={state.undo ?? undefined} onClick={() => step("undo")}>Hoàn tác</button>
            <button className="btn-quiet" disabled={!state.redo || sending} title={state.redo ?? undefined} onClick={() => step("redo")}>Làm lại</button>
          </div>
        )}
      </div>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}

      {!timeline && <Builder project={project} job={building} onBuild={(options) => send(`${url}/timeline/build`, options)} onStop={(r) => send(`/renders/${r}`, undefined, "DELETE")} />}
      {timeline && (
        <>
          <div className="grid items-start gap-8 lg:grid-cols-[19rem_1fr]">
            <Screen projectId={id} state={state} timeline={timeline} preview={preview} now={now} setNow={setNow} sending={sending}
              onPreview={() => send(`${url}/renders`, { kind: "preview" })} onStop={(r) => send(`/renders/${r}`, undefined, "DELETE")} />
            <div className="min-w-0 space-y-6">
              <Chat messages={state.messages} target={text ? `chữ "${sentence(text)}"` : clip ? `đoạn hình ${time(clip.start)} đến ${time(clip.end)}` : null}
                onSend={(message) => send(`${url}/chat`, { text: message, now, selected: text || clip ? selected : null })}
                onAnswer={(message, answer) => send(`${url}/chat/${message}/${answer}`)} />
              <Tracks timeline={timeline} project={project} labels={labels.labels} selected={selected} now={now}
                onSelect={(s, at) => { setSelected(s); setNow(at); }} onSeek={setNow} />
              <div className="flex flex-wrap gap-2">
                <button className="btn-quiet bg-white" disabled={sending} onClick={() => edit({ op: "split_clip", at: now })}>Tách hình tại {time(now)}</button>
                <button className="btn-quiet bg-white" disabled={sending || now > timeline.duration - 0.2}
                  onClick={() => edit({ op: "add_text", text: "Chữ mới", start: now, end: Math.min(timeline.duration, now + 2) })}>Thêm chữ tại {time(now)}</button>
              </div>
              {clip && <ClipForm key={`${clip.id}-${state.version}`} clip={clip} first={clip === timeline.clips[0]} project={project} labels={labels.labels} edit={edit} />}
              {text && <TextForm key={`${text.id}-${state.version}`} text={text} timeline={timeline} edit={edit} onDelete={() => { setSelected(null); edit({ op: "delete_text", id: text.id }); }} />}
              {!clip && !text && <p className="text-stone-700">Chọn một đoạn hình hoặc cụm chữ trên timeline để sửa.</p>}
            </div>
          </div>
          <Exports exports={exports} version={state.version} onExport={() => send(`${url}/renders`, { kind: "export" })} onDelete={(r) => send(`/renders/${r}`, undefined, "DELETE")} />
          <details className="mt-10">
            <summary className="cursor-pointer font-medium">Dựng lại từ kịch bản</summary>
            <p className="mt-2 text-sm text-stone-700">Dùng khi bạn đã đổi kịch bản, loại cảnh hoặc phong cách. Các chỗ sửa tay trên timeline sẽ mất, nhưng vẫn hoàn tác được.</p>
            <Builder project={project} job={building} onBuild={(options) => send(`${url}/timeline/build`, options)} onStop={(r) => send(`/renders/${r}`, undefined, "DELETE")} />
          </details>
        </>
      )}
    </>
  );
}

function Job({ job, onStop }: { job: Render; onStop: (id: string) => void }) {
  return busy(job) ? (
    <div className="text-sm">
      <Progress label={job.stage || "Đang chờ"} value={job.progress} />
      <button className="btn-quiet -ml-3" onClick={() => onStop(job.id)}>Dừng</button>
    </div>
  ) : job.status === "failed" ? <p role="alert" className="text-sm text-red-800">{job.error}</p> : null;
}

function Builder({ project, job, onBuild, onStop }: {
  project: ProjectDetail; job?: Render; onBuild: (options: { cut_silences: boolean; big_titles: boolean }) => void; onStop: (id: string) => void;
}) {
  const [silences, setSilences] = useState(true);
  const [titles, setTitles] = useState(true);
  if (!project.assets.some((a) => a.role === "presenter" && a.content)) {
    return <p>Chưa có lời dẫn. Hãy <a className="font-medium text-teal-800 underline" href={`#/du-an/${project.id}/ghep-canh`}>phân tích lời dẫn và cảnh</a> trước.</p>;
  }
  const box = (label: string, on: boolean, change: (on: boolean) => void) => (
    <label className="flex min-h-11 items-center gap-2">
      <input type="checkbox" className="h-4 w-4 accent-teal-800" checked={on} onChange={(e) => change(e.target.checked)} />{label}
    </label>
  );
  return (
    <div className="mt-3 max-w-xl rounded-md bg-white p-4">
      {job && <Job job={job} onStop={onStop} />}
      {!busy(job) && (
        <>
          {!project.style_id && <p className="mb-2 text-sm">Dự án chưa chọn phong cách nên sẽ dùng kiểu chữ mặc định. Chọn phong cách ở mục C của dự án.</p>}
          {box("Cắt khoảng lặng giữa các câu", silences, setSilences)}
          {box("Chữ lớn sau lưng người dẫn cho từ khóa", titles, setTitles)}
          <button className="btn mt-2" onClick={() => onBuild({ cut_silences: silences, big_titles: titles })}>Dựng từ kịch bản</button>
        </>
      )}
    </div>
  );
}

/** Khung hình do chính bộ xuất video vẽ; có bản xem nhanh khớp timeline thì phát được. */
function Screen({ projectId, state, timeline, preview, now, setNow, sending, onPreview, onStop }: {
  projectId: string; state: TimelineState; timeline: Timeline; preview?: Render; now: number; setNow: (t: number) => void; sending: boolean;
  onPreview: () => void; onStop: (id: string) => void;
}) {
  const fresh = preview?.status === "ready" && preview.version === state.version;
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // Chờ người dùng ngừng kéo rồi mới vẽ khung mới.
  useEffect(() => {
    if (playing) return;
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/projects/${projectId}/timeline/frame?t=${now.toFixed(3)}`, { signal: stop.signal });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.detail ?? "Không vẽ được khung hình.");
        const image = URL.createObjectURL(await res.blob());
        if (stop.signal.aborted) return URL.revokeObjectURL(image);
        setFrame((old) => { if (old) URL.revokeObjectURL(old); return image; });
        setError("");
      } catch (e) {
        if (!stop.signal.aborted) setError((e as Error).message);
      }
      if (!stop.signal.aborted) setLoading(false);
    }, 150);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [projectId, now, timeline, playing]);

  useEffect(() => { if (!fresh) setPlaying(false); }, [fresh]);
  const toggle = () => {
    const v = video.current!;
    if (playing) return v.pause();
    v.currentTime = now >= timeline.duration - 0.1 ? 0 : now;
    v.play().catch((e: Error) => setError(e.message));
  };
  return (
    <section aria-label="Màn hình" className="mx-auto w-full max-w-xs lg:sticky lg:top-4">
      <div className="relative overflow-hidden rounded-md bg-black" style={{ aspectRatio: `${timeline.width} / ${timeline.height}` }}>
        {frame && <img src={frame} alt={`Khung hình lúc ${time(now)}`} className="absolute inset-0 h-full w-full" />}
        {fresh && (
          <video ref={video} playsInline preload="auto" src={`/api/renders/${preview.id}/file`} className={`absolute inset-0 h-full w-full ${playing ? "" : "invisible"}`}
            onPlay={() => setPlaying(true)} onPause={(e) => { setPlaying(false); setNow(Math.min(e.currentTarget.currentTime, timeline.duration)); }}
            onTimeUpdate={(e) => !e.currentTarget.paused && setNow(e.currentTarget.currentTime)} />
        )}
        {loading && !playing && <span className="absolute top-2 right-2 rounded bg-black/70 px-2 py-1 text-xs text-white">Đang vẽ</span>}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
      <div className="mt-2 flex items-center gap-3">
        {fresh && <button className="btn shrink-0" onClick={toggle}>{playing ? "Dừng" : "Phát"}</button>}
        <input type="range" aria-label="Vị trí" className="min-w-0 flex-1 accent-teal-800" min={0} max={timeline.duration} step={1 / 30} value={now}
          onChange={(e) => { video.current?.pause(); setNow(Number(e.target.value)); }} />
        <span className="shrink-0 text-sm tabular-nums">{time(now)}/{time(timeline.duration)}</span>
      </div>
      {!fresh && (
        <div className="mt-2">
          {preview && <Job job={preview} onStop={onStop} />}
          {!busy(preview) && (
            <>
              <button className="btn w-full" disabled={sending} onClick={onPreview}>Tạo bản xem nhanh</button>
              <p className="mt-1 text-sm text-stone-600">Khung hình trên đã đúng như bản xuất. Tạo bản xem nhanh để phát cả hình và tiếng.</p>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function Tracks({ timeline, project, labels, selected, now, onSelect, onSeek }: {
  timeline: Timeline; project: ProjectDetail; labels: Record<string, string>; selected: Selection; now: number;
  onSelect: (s: Selection, at: number) => void; onSeek: (t: number) => void;
}) {
  const [zoom, setZoom] = useState(70); // điểm ảnh mỗi giây
  const box = (start: number, end: number) => ({ left: start * zoom, width: Math.max(4, (end - start) * zoom - 2) });
  const seek = (e: PointerEvent<HTMLDivElement>) => {
    const left = e.currentTarget.getBoundingClientRect().left;
    onSeek(Math.min(timeline.duration, Math.max(0, (e.clientX - left) / zoom)));
  };
  const block = (key: string, active: boolean, colors: string, style: object, label: string, click: () => void, children: ReactNode) => (
    <button key={key} aria-label={label} aria-pressed={active} title={label} onClick={click} style={style}
      className={`absolute inset-y-0 overflow-hidden rounded px-1.5 text-left text-xs whitespace-nowrap ${colors} ${active ? "ring-2 ring-teal-900 ring-inset" : ""}`}>{children}</button>
  );
  const texts = (layer: TextItem["layer"]) => timeline.texts.filter((t) => t.layer === layer).map((t) =>
    block(t.id, selected?.kind === "text" && selected.id === t.id, layer === "front" ? "bg-amber-200" : "bg-orange-300", box(t.start, t.end),
      `Chữ ${sentence(t)}, ${time(t.start)}`, () => onSelect({ kind: "text", id: t.id }, Math.max(t.start, t.end - 0.1)), sentence(t)));
  return (
    <section aria-label="Timeline">
      <div className="mb-2 flex items-center justify-between gap-4">
        <h2 className="text-lg font-semibold">Timeline</h2>
        <label className="flex items-center gap-2 text-sm">Thu phóng
          <input type="range" className="w-32 accent-teal-800" min={15} max={200} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
        </label>
      </div>
      <div className="overflow-x-auto rounded-md bg-white p-3">
        <div className="relative space-y-1.5" style={{ width: timeline.duration * zoom }}>
          <div className="relative h-7 cursor-pointer touch-pan-x border-b border-stone-300 select-none" onPointerDown={seek}>
            {Array.from({ length: Math.floor(timeline.duration / (zoom < 40 ? 5 : 1)) + 1 }, (_, i) => i * (zoom < 40 ? 5 : 1)).map((s) => (
              <span key={s} className="absolute bottom-1 border-l border-stone-400 pl-1 text-xs text-stone-600 tabular-nums" style={{ left: s * zoom }}>{s}s</span>
            ))}
          </div>
          <div className="relative h-9">{texts("behind_person")}</div>
          <div className="relative h-9">{texts("front")}</div>
          <div className="relative h-16">
            {timeline.clips.map((c) => {
              const scene = c.scene_id ? (project.assets.find((a) => a.id === c.source)?.content as SceneList | null)?.scenes.find((s) => s.id === c.scene_id) : null;
              const name = c.scene_id ? (scene ? labels[scene.label] : "Căn nhà") : "Người dẫn";
              return block(c.id, selected?.kind === "clip" && selected.id === c.id, c.scene_id ? "bg-teal-200" : "bg-stone-300", box(c.start, c.end),
                `${name}, ${time(c.start)}`, () => onSelect({ kind: "clip", id: c.id }, c.start + Math.min(0.5, (c.end - c.start) / 2)), (
                  <span className="flex h-full items-center gap-1.5">
                    {c.transition !== "cut" && <span className="absolute inset-y-0 left-0 w-1 bg-teal-900" />}
                    {scene && <img src={`/api/assets/${c.source}/scenes/${scene.id}/thumbnail`} alt="" className="h-14 w-8 shrink-0 rounded-sm object-cover" />}
                    {name}
                  </span>
                ));
            })}
          </div>
          <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-700" style={{ left: now * zoom }} />
        </div>
      </div>
      <p className="mt-1 text-sm text-stone-600">Từ trên xuống: chữ sau lưng người, chữ trước, hình. Vạch đậm đầu đoạn hình là có hiệu ứng chuyển cảnh.</p>
    </section>
  );
}

/** Ô số chỉ gửi khi rời ô hoặc nhấn Enter. */
function NumberField({ label, value, min, max, step, onCommit }: {
  label: string; value: number; min: number; max: number; step: number; onCommit: (v: number) => void;
}) {
  const shown = Number(value.toFixed(2));
  return (
    <label className="block text-sm font-medium">{label}
      <input type="number" className="field mt-1 text-base font-normal" defaultValue={shown} min={min} max={max} step={step}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        onBlur={(e) => {
          const v = e.target.valueAsNumber;
          if (Number.isNaN(v)) e.target.value = String(shown);
          else if (v !== shown) onCommit(Math.min(max, Math.max(min, v)));
        }} />
    </label>
  );
}

function ClipForm({ clip, first, project, labels, edit }: {
  clip: Clip; first: boolean; project: ProjectDetail; labels: Record<string, string>; edit: (op: EditOp) => void;
}) {
  const length = clip.end - clip.start;
  return (
    <section aria-label="Sửa đoạn hình" className="rounded-md bg-white p-4">
      <h3 className="mb-3 font-semibold">Đoạn hình {time(clip.start)}–{time(clip.end)}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="block text-sm font-medium">Hình
          <select className="field mt-1 text-base font-normal" value={clip.scene_id ? `${clip.source}:${clip.scene_id}` : "presenter"}
            onChange={(e) => edit({ op: "set_clip", id: clip.id, choice: e.target.value })}>
            <option value="presenter">Người dẫn</option>
            {project.assets.filter((a) => a.role === "house" && a.content).map((a) => (
              <optgroup key={a.id} label={a.original_name}>
                {(a.content as SceneList).scenes.map((s) => (
                  <option key={s.id} value={`${a.id}:${s.id}`} disabled={s.end - s.start < length - 0.05}>
                    {labels[s.label]}, dài {(s.end - s.start).toFixed(1)} giây
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {!first && (
          <>
            <NumberField label="Bắt đầu (giây)" value={clip.start} min={0} max={clip.end} step={0.1} onCommit={(start) => edit({ op: "move_cut", id: clip.id, start })} />
            <label className="block text-sm font-medium">Chuyển cảnh vào đoạn này
              <select className="field mt-1 text-base font-normal" value={clip.transition}
                onChange={(e) => edit({ op: "set_transition", id: clip.id, kind: e.target.value as TransitionKind })}>
                {Object.entries(TRANSITIONS).map(([v, name]) => <option key={v} value={v}>{name}</option>)}
              </select>
            </label>
          </>
        )}
      </div>
    </section>
  );
}

function TextForm({ text, timeline, edit, onDelete }: {
  text: TextItem; timeline: Timeline; edit: (op: EditOp) => void; onDelete: () => void;
}) {
  const change = (c: Omit<Extract<EditOp, { op: "edit_text" }>, "op" | "id">) => edit({ op: "edit_text", id: text.id, ...c });
  const shown = sentence(text);
  return (
    <section aria-label="Sửa chữ" className="rounded-md bg-white p-4">
      <h3 className="mb-3 font-semibold">Chữ {time(text.start)}–{time(text.end)}</h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="block text-sm font-medium sm:col-span-2">Nội dung
          <input className="field mt-1 text-base font-normal" defaultValue={shown} maxLength={300} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            onBlur={(e) => {
              const v = e.target.value.trim().replace(/\s+/g, " ");
              if (!v) e.target.value = shown;
              else if (v !== shown) change({ text: v });
            }} />
        </label>
        <label className="block text-sm font-medium">Kiểu chữ
          <select className="field mt-1 text-base font-normal" value={text.style} onChange={(e) => change({ style: e.target.value })}>
            {timeline.styles.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <NumberField label="Hiện lúc (giây)" value={text.start} min={0} max={timeline.duration} step={0.1} onCommit={(start) => change({ start })} />
        <NumberField label="Ẩn lúc (giây)" value={text.end} min={0} max={timeline.duration} step={0.1} onCommit={(end) => change({ end })} />
        <NumberField label="Cỡ chữ (%)" value={text.scale * 100} min={20} max={800} step={5} onCommit={(v) => change({ scale: v / 100 })} />
        <NumberField label="Vị trí ngang (%)" value={text.x * 100} min={0} max={100} step={1} onCommit={(v) => change({ x: v / 100 })} />
        <NumberField label="Vị trí dọc (%)" value={text.y * 100} min={0} max={100} step={1} onCommit={(v) => change({ y: v / 100 })} />
        <label className="block text-sm font-medium">Lớp
          <select className="field mt-1 text-base font-normal" value={text.layer} onChange={(e) => change({ layer: e.target.value as TextItem["layer"] })}>
            <option value="front">Trước người</option>
            <option value="behind_person">Sau lưng người dẫn</option>
          </select>
        </label>
      </div>
      <button className="btn-quiet mt-2 -ml-3 text-red-800" onClick={onDelete}>Xóa chữ này</button>
    </section>
  );
}

function Exports({ exports, version, onExport, onDelete }: {
  exports: Render[]; version: number | null; onExport: () => void; onDelete: (id: string) => void;
}) {
  const running = exports.some(busy);
  return (
    <section aria-label="Xuất video" className="mt-10">
      <h2 className="mb-3 text-lg font-semibold">Xuất video</h2>
      {!running && <button className="btn" onClick={onExport}>Xuất MP4</button>}
      <ul className="mt-3 max-w-2xl space-y-3">
        {exports.map((r) => (
          <li key={r.id} className="rounded-md bg-white p-3">
            {r.status !== "ready" ? (
              <>
                <Job job={r} onStop={onDelete} />
                {r.status === "failed" && <button className="btn-quiet -ml-3" onClick={() => onDelete(r.id)}>Bỏ qua</button>}
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{new Date(r.created_at).toLocaleString("vi-VN")}, {formatBytes(r.size_bytes ?? 0)}{r.version !== version && ", trước lần sửa mới nhất"}</span>
                <span className="flex gap-1">
                  <a className="btn-quiet inline-flex items-center" href={`/api/renders/${r.id}/file?download=true`}>Tải về</a>
                  <button className="btn-quiet text-red-800" onClick={() => confirm("Xóa bản xuất này?") && onDelete(r.id)}>Xóa</button>
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
