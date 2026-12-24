import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "./Alert";
import { api, formatBytes, formatDuration, uploadAsset, type Asset, type AspectRatio, type Health, type ProjectDetail, type Role, type StyleSummary } from "./api";
import { Progress } from "./Progress";
import { RATIOS } from "./ProjectList";

const SLOTS: { role: Role; title: string; hint: string }[] = [
  { role: "presenter", title: "A. Người dẫn", hint: "Một video bạn nói trước camera." },
  { role: "house", title: "B. Căn nhà", hint: "Nhiều clip: mặt tiền, các phòng, đường trước nhà." },
  { role: "reference", title: "C. Video mẫu", hint: "Một video có phong cách bạn muốn làm theo." },
];

interface Upload {
  key: number;
  role: Role;
  file: File;
  progress: number;
  error?: string;
}

export function ProjectPage({ id, health }: { id: string; health: Health | null }) {
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [styles, setStyles] = useState<StyleSummary[]>([]);
  const [error, setError] = useState("");
  const [uploads, setUploads] = useState<Upload[]>([]);
  const queue = useRef<Upload[]>([]);
  const active = useRef<{ key: number; abort: () => void } | null>(null);
  const nextKey = useRef(1);

  const load = useCallback(
    () => Promise.all([api<ProjectDetail>(`/projects/${id}`), api<StyleSummary[]>("/styles")])
      .then(([p, s]) => { setProject(p); setStyles(s); setError(""); }, (e: Error) => setError(e.message)),
    [id],
  );
  useEffect(() => { load(); }, [load]);

  const busy = (x: { status: string }) => x.status === "queued" || x.status === "processing";
  const working = project?.assets.some((a) => busy(a) || styles.some((s) => s.source_asset_id === a.id && busy(s)));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [working, load]);

  // Rời trang dự án thì dừng tải; đóng tab khi đang tải thì trình duyệt hỏi lại.
  useEffect(() => () => { queue.current = []; active.current?.abort(); }, []);
  const uploading = uploads.some((u) => !u.error);
  useEffect(() => {
    if (!uploading) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [uploading]);

  const patch = (key: number, change: Partial<Upload>) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...change } : u)));
  const drop = (key: number) => setUploads((list) => list.filter((u) => u.key !== key));

  // Tải lần lượt từng tệp.
  async function pump() {
    if (active.current) return;
    let item: Upload | undefined;
    while ((item = queue.current.shift())) {
      const { key, role, file } = item;
      const request = uploadAsset(id, role, file, (progress) => patch(key, { progress }));
      active.current = { key, abort: request.abort };
      try {
        await request.done;
        await load();
        drop(key);
      } catch (e) {
        if ((e as Error).name === "AbortError") drop(key);
        else patch(key, { error: (e as Error).message });
      }
      active.current = null;
    }
  }

  function add(role: Role, files: File[]) {
    const items = (role === "house" ? files : files.slice(0, 1)).map((file) => {
      const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
      let problem: string | undefined;
      if (health && !health.allowed_extensions.includes(extension)) problem = "Định dạng này không được hỗ trợ.";
      else if (health && file.size > health.max_upload_bytes) problem = `Tệp lớn hơn ${formatBytes(health.max_upload_bytes)}.`;
      return { key: nextKey.current++, role, file, progress: 0, error: problem };
    });
    setUploads((list) => [...list, ...items]);
    queue.current.push(...items.filter((u) => !u.error));
    pump();
  }

  function cancel(key: number) {
    if (active.current?.key === key) return active.current.abort();
    queue.current = queue.current.filter((u) => u.key !== key);
    drop(key);
  }

  const act = (work: Promise<unknown>) => work.then(load, (e: Error) => setError(e.message));

  async function removeProject() {
    if (!confirm(`Xóa dự án "${project!.name}" và toàn bộ video trong đó? Không thể hoàn tác.`)) return;
    try {
      await api(`/projects/${id}`, "DELETE");
      location.hash = "#/";
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <a href="#/" className="text-sm font-medium text-teal-800 hover:underline">Tất cả dự án</a>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
      {project && (
        <>
          <div className="mt-2 mb-6 flex flex-wrap items-center justify-between gap-3">
            <h1 className="min-w-0 text-2xl font-bold break-words">{project.name}</h1>
            <div className="flex items-center gap-2">
              <select aria-label="Khung hình" className="field" value={project.aspect_ratio}
                onChange={(e) => act(api(`/projects/${id}`, "PATCH", { aspect_ratio: e.target.value as AspectRatio }))}>
                {Object.entries(RATIOS).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
              </select>
              <button className="btn-quiet shrink-0 text-red-800" onClick={removeProject}>Xóa dự án</button>
            </div>
          </div>
          {project.assets.some((a) => a.role === "presenter" && a.status === "ready") && (
            <div className="mb-6 flex flex-wrap gap-2">
              <a href={`#/du-an/${id}/ghep-canh`} className="btn">Lời dẫn và ghép cảnh</a>
              <a href={`#/du-an/${id}/dung`} className="btn">Dựng video</a>
            </div>
          )}
          <div className="grid gap-8 lg:grid-cols-3 lg:gap-6">
            {SLOTS.map((slot) => {
              const assets = project.assets.filter((a) => a.role === slot.role);
              const pending = uploads.filter((u) => u.role === slot.role);
              const full = slot.role !== "house" && (assets.length > 0 || pending.some((u) => !u.error));
              return (
                <section key={slot.role} aria-label={slot.title} className="min-w-0">
                  <h2 className="text-lg font-semibold">{slot.title}</h2>
                  <p className="mb-3 text-sm text-stone-600">{slot.hint}</p>
                  {!full && <Picker multiple={slot.role === "house"} accept={health?.allowed_extensions.join(",")}
                    label={slot.title} onFiles={(files) => add(slot.role, files)} />}
                  {pending.map((u) => (
                    <div key={u.key} className="mt-3 rounded-md bg-white p-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate font-medium">{u.file.name}</span>
                        <button className="btn-quiet shrink-0" onClick={() => cancel(u.key)}>{u.error ? "Bỏ qua" : "Hủy"}</button>
                      </div>
                      {u.error ? <p className="text-red-800">{u.error}</p> : <Progress label="Đang tải lên" value={u.progress} />}
                    </div>
                  ))}
                  {assets.map((a) => (
                    <AssetCard key={a.id} asset={a}
                      needsAudio={slot.role === "presenter"}
                      onDelete={() => confirm(`Xóa "${a.original_name}" khỏi dự án?`) && act(api(`/assets/${a.id}`, "DELETE"))}
                      onRetry={() => act(api(`/assets/${a.id}/retry`, "POST"))} />
                  ))}
                  {slot.role === "reference" && (
                    <StylePanel project={project} styles={styles} asset={assets.find((a) => a.status === "ready")} act={act} />
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

function StylePanel({ project, styles, asset, act }: {
  project: ProjectDetail; styles: StyleSummary[]; asset?: Asset; act: (work: Promise<unknown>) => void;
}) {
  const own = asset ? styles.filter((s) => s.source_asset_id === asset.id) : [];
  const running = own.find((s) => s.status === "queued" || s.status === "processing");
  const failed = own.find((s) => s.status === "failed");
  const ready = styles.filter((s) => s.status === "ready");
  const analysed = own.some((s) => s.status === "ready");
  return (
    <div className="mt-4 space-y-3">
      {running && (
        <div className="rounded-md bg-white p-3 text-sm">
          <Progress label={running.stage || "Đang chờ phân tích"} value={running.progress} />
          <button className="btn-quiet -ml-3" onClick={() => act(api(`/styles/${running.id}`, "DELETE"))}>Dừng phân tích</button>
        </div>
      )}
      {!running && failed && (
        <div className="rounded-md bg-white p-3 text-sm">
          <p role="alert" className="text-red-800">{failed.error}</p>
          <button className="btn-quiet -ml-3" onClick={() => act(api(`/styles/${failed.id}/retry`, "POST"))}>Thử lại</button>
          <button className="btn-quiet" onClick={() => act(api(`/styles/${failed.id}`, "DELETE"))}>Bỏ qua</button>
        </div>
      )}
      {asset && !running && !failed && (
        <button className={analysed ? "btn-quiet -ml-3" : "btn w-full"} onClick={() => act(api(`/assets/${asset.id}/analyse`, "POST"))}>
          {analysed ? "Phân tích lại video này" : "Phân tích phong cách"}
        </button>
      )}
      {ready.length > 0 && (
        <label className="block text-sm font-medium">
          Phong cách dùng cho dự án
          <select className="field mt-1 text-base font-normal" value={project.style_id ?? ""}
            onChange={(e) => act(api(`/projects/${project.id}`, "PATCH", { style_id: e.target.value || null }))}>
            <option value="">Chưa chọn</option>
            {ready.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}
      {project.style_id && (
        <a href={`#/phong-cach/${project.style_id}`} className="inline-block font-medium text-teal-800 hover:underline">Xem và sửa phong cách</a>
      )}
    </div>
  );
}

function Picker({ label, multiple, accept, onFiles }: {
  label: string; multiple: boolean; accept?: string; onFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <label
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files]); }}
      className={`flex min-h-24 cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed p-4 text-center focus-within:border-teal-800 hover:border-teal-800 ${over ? "border-teal-800 bg-teal-50" : "border-stone-400"}`}
    >
      <span className="font-medium text-teal-900">Chọn {multiple ? "các video" : "video"}</span>
      <span className="text-sm text-stone-600">hoặc kéo thả vào đây</span>
      <input type="file" className="sr-only" aria-label={`Chọn video cho ${label}`} multiple={multiple} accept={accept}
        onChange={(e) => { onFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
    </label>
  );
}

function AssetCard({ asset, needsAudio, onDelete, onRetry }: {
  asset: Asset; needsAudio: boolean; onDelete: () => void; onRetry: () => void;
}) {
  const m = asset.metadata;
  return (
    <article className="mt-3 overflow-hidden rounded-md bg-white">
      {asset.status === "ready" && (
        <video controls playsInline preload="none" className="max-h-96 w-full bg-black"
          style={m ? { aspectRatio: `${m.width} / ${m.height}` } : undefined}
          poster={`/api/assets/${asset.id}/thumbnail`} src={`/api/assets/${asset.id}/proxy`} />
      )}
      <div className="p-3 text-sm">
        <p className="font-medium break-words">{asset.original_name}</p>
        {m && (
          <p className="mt-1 text-stone-700">
            {formatDuration(m.duration)}, {m.width}×{m.height}, {m.fps ? `${Math.round(m.fps * 100) / 100} fps, ` : ""}
            {m.video_codec.toUpperCase()}{m.hdr ? " HDR" : ""}, {m.has_audio ? "có tiếng" : "không có tiếng"}, {formatBytes(asset.size_bytes)}
          </p>
        )}
        {m && needsAudio && !m.has_audio && (
          <p className="mt-1 text-red-800">Video người dẫn không có tiếng nên sẽ không nhận diện được lời nói.</p>
        )}
        {asset.status === "queued" && <p className="mt-1 text-stone-700">Đang chờ xử lý</p>}
        {asset.status === "processing" && <Progress label="Đang tạo bản xem thử" value={asset.progress} />}
        {asset.status === "failed" && <p role="alert" className="mt-1 text-red-800">{asset.error}</p>}
        <div className="mt-1 -ml-3">
          {asset.status === "failed" && <button className="btn-quiet" onClick={onRetry}>Thử lại</button>}
          <button className="btn-quiet text-red-800" onClick={onDelete}>Xóa</button>
        </div>
      </div>
    </article>
  );
}
