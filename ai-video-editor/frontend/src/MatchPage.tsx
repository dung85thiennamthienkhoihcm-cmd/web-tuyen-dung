import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "./Alert";
import { api, formatDuration, type Asset, type Plan, type PlanItem, type ProjectDetail, type Scene, type SceneLabels, type SceneList, type SpeechModel } from "./api";
import { Progress } from "./Progress";

const time = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
const thumb = (clip: string, scene: string) => `/api/assets/${clip}/scenes/${scene}/thumbnail`;
const busy = (a: Asset) => a.content_status === "queued" || a.content_status === "processing";

export function MatchPage({ id }: { id: string }) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [labels, setLabels] = useState<SceneLabels | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(
    () => Promise.all([api<ProjectDetail>(`/projects/${id}`), api<Plan>(`/projects/${id}/plan`)])
      .then(([p, q]) => { setProject(p); setPlan(q); setError(""); }, (e: Error) => setError(e.message)),
    [id],
  );
  useEffect(() => {
    load();
    api<SceneLabels>("/scene-labels").then(setLabels, (e: Error) => setError(e.message));
  }, [load]);
  const working = project?.assets.some(busy);
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [working, load]);

  const act = (work: Promise<unknown>) => work.then(load, (e: Error) => setError(e.message));
  const back = <a href={`#/du-an/${id}`} className="text-sm font-medium text-teal-800 hover:underline">Về dự án</a>;
  if (!project || !plan || !labels) return <>{back}{error && <div className="mt-3"><Alert>{error}</Alert></div>}</>;

  const presenter = project.assets.find((a) => a.role === "presenter" && a.status === "ready");
  const clips = project.assets.filter((a) => a.role === "house" && a.status === "ready");
  const usable = [...(presenter ? [presenter] : []), ...clips];
  const waiting = usable.filter((a) => a.content_status === null || a.content_status === "failed");
  return (
    <>
      {back}
      <h1 className="mt-2 text-2xl font-bold break-words">Lời dẫn và ghép cảnh</h1>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <p className="text-stone-700">{project.name}</p>
        {plan.items.length > 0 && <a href={`#/du-an/${id}/dung`} className="btn">Dựng video</a>}
      </div>
      {error && <div className="mb-4"><Alert>{error}</Alert></div>}
      {!presenter && <p>Dự án chưa có video người dẫn. Hãy thêm ở mục A của dự án.</p>}

      {presenter && (working || waiting.length > 0) && (
        <AnalysePanel project={project} assets={usable} waiting={waiting} working={!!working} act={act} />
      )}
      {presenter && plan.items.length > 0 && (
        <div className="grid items-start gap-8 lg:grid-cols-[20rem_1fr]">
          <Preview plan={plan} presenter={presenter} ratio={project.aspect_ratio} />
          <section aria-label="Kịch bản">
            <h2 className="text-lg font-semibold">Kịch bản theo lời nói</h2>
            <p className="mb-3 text-sm text-stone-600">Bấm vào câu để sửa chữ nghe sai. Hình sẽ được chọn lại theo chữ mới.</p>
            <ol className="space-y-3">
              {plan.items.map((item) => (
                <PlanRow key={item.phrase_id} item={item} clips={clips} labels={labels.labels}
                  onText={(text) => act(api(`/assets/${presenter.id}/phrases/${item.phrase_id}`, "PATCH", { text }))}
                  onChoice={(choice) => act(api(`/projects/${id}/plan/${item.phrase_id}`, "PUT", { choice }))} />
              ))}
            </ol>
            {plan.silences.length > 0 && (
              <p className="mt-4 text-sm text-stone-700">
                Khoảng lặng: {plan.silences.map((s) => `${time(s.start)}–${time(s.end)}`).join(", ")}. Chưa đoạn nào bị cắt.
              </p>
            )}
            <button className="btn-quiet mt-2 -ml-3" onClick={() =>
              confirm("Nghe lại từ đầu? Chữ và cảnh bạn đã sửa trong kịch bản sẽ mất.") && act(api(`/assets/${presenter.id}/content/redo`, "POST"))}>
              Nghe lại lời dẫn
            </button>
          </section>
        </div>
      )}
      {clips.some((c) => c.content) && (
        <section className="mt-10" aria-label="Cảnh căn nhà">
          <h2 className="text-lg font-semibold">Cảnh căn nhà</h2>
          <p className="mb-3 text-sm text-stone-600">Máy đoán loại cảnh từ hình. Sửa lại nếu sai, kịch bản sẽ đổi theo.</p>
          <div className="space-y-6">
            {clips.filter((c) => c.content).map((clip) => (
              <div key={clip.id}>
                <h3 className="mb-2 font-medium break-words">{clip.original_name}</h3>
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
                  {(clip.content as SceneList).scenes.map((scene) => (
                    <SceneCard key={scene.id} clip={clip.id} scene={scene} labels={labels}
                      onLabel={(label) => act(api(`/assets/${clip.id}/scenes/${scene.id}`, "PATCH", { label }))} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function AnalysePanel({ project, assets, waiting, working, act }: {
  project: ProjectDetail; assets: Asset[]; waiting: Asset[]; working: boolean; act: (work: Promise<unknown>) => void;
}) {
  const [model, setModel] = useState<SpeechModel>(project.speech_model);
  const speech = waiting.some((a) => a.role === "presenter");
  const url = `/projects/${project.id}/content`;
  return (
    <div className="mb-8 max-w-xl rounded-md bg-white p-4">
      {assets.filter((a) => busy(a) || a.content_status === "failed").map((a) => (
        <div key={a.id} className="mb-3 text-sm">
          <p className="font-medium break-words">{a.original_name}</p>
          {busy(a) ? <Progress label={a.content_stage || "Đang chờ"} value={a.content_progress} />
            : <p role="alert" className="text-red-800">{a.content_error}</p>}
        </div>
      ))}
      {working ? (
        <button className="btn-quiet -ml-3" onClick={() => act(api(url, "DELETE"))}>Dừng phân tích</button>
      ) : (
        <>
          {speech && (
            <label className="mb-3 block text-sm font-medium">
              Mô hình nghe tiếng Việt
              <select className="field mt-1 w-full text-base font-normal" value={model} onChange={(e) => setModel(e.target.value as SpeechModel)}>
                <option value="accurate">Chính xác: tải 1,6 GB một lần, cần khoảng 4 GB RAM trống</option>
                <option value="light">Nhẹ: tải 0,5 GB một lần, dễ nghe sai hơn</option>
              </select>
            </label>
          )}
          <button className="btn" onClick={() => act(api(url, "POST", { speech_model: model }))}>
            {waiting.some((a) => a.content_status === "failed") ? "Thử lại" : speech ? "Phân tích lời dẫn và cảnh" : `Phân tích ${waiting.length} clip mới`}
          </button>
        </>
      )}
    </div>
  );
}

function PlanRow({ item, clips, labels, onText, onChoice }: {
  item: PlanItem; clips: Asset[]; labels: Record<string, string>; onText: (text: string) => void; onChoice: (choice: string | null) => void;
}) {
  const [text, setText] = useState(item.text);
  useEffect(() => setText(item.text), [item.text]);
  const commit = () => {
    const clean = text.trim().replace(/\s+/g, " ");
    if (!clean) setText(item.text);
    else if (clean !== item.text) onText(clean);
  };
  const footage = item.shots.filter((s) => s.scene_id);
  return (
    <li className="flex gap-3 rounded-md bg-white p-3">
      <div className="flex w-14 shrink-0 flex-col gap-1">
        {footage.map((s, i) => (
          <img key={i} src={thumb(s.source, s.scene_id!)} alt="" className="aspect-[9/16] w-14 rounded object-cover" />
        ))}
        {footage.length < item.shots.length && <span className="rounded bg-stone-200 px-1 py-2 text-center text-xs">Người dẫn</span>}
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-stone-600 tabular-nums">{time(item.start)}–{time(item.end)} · {item.topic_name}</p>
        <textarea aria-label={`Lời nói từ ${time(item.start)}`} rows={2} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
          className="field-sizing-content -mx-2 w-[calc(100%+1rem)] resize-none rounded border border-transparent px-2 py-1 text-base hover:border-stone-300 focus:border-teal-800" />
        {item.unsure && <p className="text-amber-900">Có từ nghe chưa chắc, nên kiểm tra.</p>}
        <p className="text-stone-700">{item.reason}</p>
        <select aria-label={`Hình cho câu lúc ${time(item.start)}`} className="field mt-2 w-full max-w-sm" value={item.choice ?? ""}
          onChange={(e) => onChoice(e.target.value || null)}>
          <option value="">Máy tự chọn hình</option>
          <option value="presenter">Người dẫn</option>
          {clips.filter((c) => c.content).map((c) => (
            <optgroup key={c.id} label={c.original_name}>
              {(c.content as SceneList).scenes.map((s) => (
                <option key={s.id} value={`${c.id}:${s.id}`}>{labels[s.label]}, {time(s.start)}–{time(s.end)}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>
    </li>
  );
}

function SceneCard({ clip, scene, labels, onLabel }: {
  clip: string; scene: Scene; labels: SceneLabels; onLabel: (label: string) => void;
}) {
  const unsure = !scene.edited && (scene.label === "other" || scene.confidence < labels.unsure_below);
  return (
    <li className="min-w-0 overflow-hidden rounded-md bg-white text-sm">
      <img src={thumb(clip, scene.id)} alt={labels.labels[scene.label]} className="aspect-[3/4] w-full bg-stone-200 object-cover" />
      <div className="p-2">
        <p className="text-stone-600 tabular-nums">{time(scene.start)}–{time(scene.end)}</p>
        <select aria-label={`Loại cảnh lúc ${time(scene.start)}`} className="field mt-1 w-full" value={scene.label} onChange={(e) => onLabel(e.target.value)}>
          {Object.entries(labels.labels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
        {unsure && (
          <>
            <p className="mt-1 text-amber-900">Chưa chắc, nên kiểm tra</p>
            <button className="btn-quiet -ml-3" onClick={() => onLabel(scene.label)}>Đúng rồi</button>
          </>
        )}
      </div>
    </li>
  );
}

const RATIO = { "9:16": "9 / 16", "16:9": "16 / 9", "1:1": "1", "4:5": "4 / 5" };

/** Xem thử: video người dẫn chạy liên tục làm đồng hồ và tiếng, hình căn nhà phủ lên trên đúng lúc. */
function Preview({ plan, presenter, ratio }: { plan: Plan; presenter: Asset; ratio: ProjectDetail["aspect_ratio"] }) {
  const main = useRef<HTMLVideoElement>(null);
  const over = useRef<HTMLVideoElement>(null);
  const [shown, setShown] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const total = plan.items.at(-1)!.end;

  const sync = useCallback(() => {
    const a = main.current, b = over.current;
    if (!a || !b) return;
    const t = a.currentTime;
    setNow(t);
    const shot = plan.items.flatMap((i) => i.shots).find((s) => t >= s.start && t < s.end);
    if (!shot?.scene_id) {
      b.pause();
      setShown(false);
      return;
    }
    const src = `/api/assets/${shot.source}/proxy`;
    if (b.getAttribute("src") !== src) b.src = src;
    const want = shot.source_start + t - shot.start;
    if (Math.abs(b.currentTime - want) > 0.25 && !b.seeking) b.currentTime = want;
    if (a.paused) b.pause();
    else if (b.paused) b.play().catch(() => {});
    setShown(b.readyState >= 2);
  }, [plan]);

  useEffect(() => {
    sync();
    if (!playing) return;
    let frame = requestAnimationFrame(function tick() { sync(); frame = requestAnimationFrame(tick); });
    return () => cancelAnimationFrame(frame);
  }, [playing, sync]);

  const toggle = () => {
    const a = main.current!;
    if (!a.paused) return a.pause();
    if (a.currentTime >= total) a.currentTime = 0;
    a.play().catch(() => {});
  };
  return (
    <section aria-label="Xem thử" className="mx-auto w-full max-w-xs lg:sticky lg:top-4">
      <div className="relative overflow-hidden rounded-md bg-black" style={{ aspectRatio: RATIO[ratio] }}>
        <video ref={main} playsInline preload="auto" src={`/api/assets/${presenter.id}/proxy`} className="absolute inset-0 h-full w-full object-cover"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onSeeked={sync}
          onTimeUpdate={(e) => e.currentTarget.currentTime >= total && e.currentTarget.pause()} />
        <video ref={over} playsInline muted preload="auto" onSeeked={sync} onLoadedData={sync}
          className={`absolute inset-0 h-full w-full object-cover ${shown ? "" : "invisible"}`} />
      </div>
      <div className="mt-2 flex items-center gap-3">
        <button className="btn shrink-0" onClick={toggle}>{playing ? "Dừng" : "Phát"}</button>
        <input type="range" aria-label="Vị trí xem thử" className="min-w-0 flex-1 accent-teal-800" min={0} max={total} step={0.1} value={Math.min(now, total)}
          onChange={(e) => { main.current!.currentTime = Number(e.target.value); setNow(Number(e.target.value)); }} />
        <span className="shrink-0 text-sm tabular-nums">{formatDuration(now)}/{formatDuration(total)}</span>
      </div>
      <p className="mt-2 text-sm text-stone-600">Xem thử hình ghép với giọng gốc. Chữ và hiệu ứng có ở trang Dựng video.</p>
    </section>
  );
}
