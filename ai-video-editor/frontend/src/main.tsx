import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Alert } from "./Alert";
import { api, formatBytes, type Health } from "./api";
import { ProjectList } from "./ProjectList";
import { ProjectPage } from "./ProjectPage";
import "./style.css";

const currentProject = () => location.hash.match(/^#\/du-an\/(\w+)$/)?.[1] ?? null;

function App() {
  const [projectId, setProjectId] = useState(currentProject);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const onHash = () => setProjectId(currentProject());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    api<Health>("/health").then(setHealth, (e: Error) => setError(e.message));
  }, [projectId]);

  return (
    <>
      <header className="border-b border-stone-300 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 px-4 py-3">
          <a href="#/" className="text-lg font-bold">AI Video Editor Pro</a>
          {health && <span className="text-sm text-stone-600">Ổ đĩa còn trống {formatBytes(health.disk_free_bytes)}</span>}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        {error && <Alert>{error}</Alert>}
        {health?.status === "degraded" && (
          <Alert>Máy chưa cài FFmpeg nên chưa xử lý được video. Xem cách cài trong README.md.</Alert>
        )}
        {projectId ? <ProjectPage key={projectId} id={projectId} health={health} /> : <ProjectList />}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
