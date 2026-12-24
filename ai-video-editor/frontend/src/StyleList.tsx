import { useCallback, useEffect, useState } from "react";
import { Alert } from "./Alert";
import { api, type StyleSummary } from "./api";
import { Progress } from "./Progress";

export function StyleList() {
  const [styles, setStyles] = useState<StyleSummary[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(
    () => api<StyleSummary[]>("/styles").then((s) => { setStyles(s); setError(""); }, (e: Error) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const working = styles?.some((s) => s.status === "queued" || s.status === "processing");
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [working, load]);

  return (
    <>
      <h1 className="mb-4 text-2xl font-bold">Phong cách</h1>
      {error && <Alert>{error}</Alert>}
      {styles?.length === 0 && (
        <p className="text-stone-600">Chưa có phong cách nào. Mở một dự án, tải video mẫu lên rồi bấm “Phân tích phong cách”.</p>
      )}
      <ul className="divide-y divide-stone-300">
        {styles?.map((s) => (
          <li key={s.id} className="px-2 py-4">
            {s.status === "ready"
              ? <a href={`#/phong-cach/${s.id}`} className="font-semibold break-words hover:underline">{s.name}</a>
              : <span className="font-semibold break-words">{s.name}</span>}
            <p className="text-sm break-words text-stone-600">Từ video {s.source_name}</p>
            {s.status === "failed" && <p className="text-sm text-red-800">{s.error}</p>}
            {(s.status === "processing" || s.status === "queued") && (
              <div className="max-w-sm text-sm"><Progress label={s.stage || "Đang chờ"} value={s.progress} /></div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
