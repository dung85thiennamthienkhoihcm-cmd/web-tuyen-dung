import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "./Alert";
import { api, type AspectRatio, type Project, type ProjectSummary } from "./api";

export const RATIOS: Record<AspectRatio, string> = {
  "9:16": "9:16 dọc (TikTok)",
  "4:5": "4:5 dọc",
  "1:1": "1:1 vuông",
  "16:9": "16:9 ngang",
};

export function ProjectList() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [name, setName] = useState("");
  const [ratio, setRatio] = useState<AspectRatio>("9:16");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<ProjectSummary[]>("/projects").then(setProjects, (e: Error) => setError(e.message));
  }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const p = await api<Project>("/projects", "POST", { name, aspect_ratio: ratio });
      location.hash = `#/du-an/${p.id}`;
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <h1 className="mb-4 text-2xl font-bold">Dự án</h1>
      {error && <Alert>{error}</Alert>}
      <form onSubmit={create} className="mb-8 grid items-end gap-3 sm:grid-cols-[1fr_14rem_auto]">
        <label className="text-sm font-medium">
          Tên dự án
          <input className="field mt-1 text-base font-normal" value={name} maxLength={120} required
            onChange={(e) => setName(e.target.value)} placeholder="Ví dụ: Nhà phố 4 tầng" />
        </label>
        <label className="text-sm font-medium">
          Khung hình
          <select className="field mt-1 text-base font-normal" value={ratio}
            onChange={(e) => setRatio(e.target.value as AspectRatio)}>
            {Object.entries(RATIOS).map(([v, text]) => <option key={v} value={v}>{text}</option>)}
          </select>
        </label>
        <button className="btn" disabled={busy || !name.trim()}>Tạo dự án</button>
      </form>
      {projects?.length === 0 && <p className="text-stone-600">Chưa có dự án nào. Đặt tên ở trên để tạo dự án đầu tiên.</p>}
      <ul className="divide-y divide-stone-300">
        {projects?.map((p) => (
          <li key={p.id}>
            <a href={`#/du-an/${p.id}`} className="flex flex-wrap items-baseline justify-between gap-x-4 px-2 py-4 hover:bg-stone-200">
              <span className="min-w-0 font-semibold break-words">{p.name}</span>
              <span className="text-sm text-stone-600">
                {p.aspect_ratio}, {p.asset_count} video, sửa {new Date(p.updated_at).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
