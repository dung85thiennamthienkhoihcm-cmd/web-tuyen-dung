import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Alert } from "./Alert";
import { api, formatBytes, type Health } from "./api";
import { MatchPage } from "./MatchPage";
import { EditorPage } from "./EditorPage";
import { ProjectList } from "./ProjectList";
import { ProjectPage } from "./ProjectPage";
import { StyleList } from "./StyleList";
import { StylePage } from "./StylePage";
import "./style.css";

function currentPage() {
  const [, page, id, tab] = location.hash.split("/");
  return { page, id, tab };
}

function App() {
  const [{ page, id, tab }, setPage] = useState(currentPage);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const onHash = () => setPage(currentPage());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    api<Health>("/health").then(setHealth, (e: Error) => setError(e.message));
  }, [page, id]);

  return (
    <>
      <header className="border-b border-stone-300 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 px-4 py-3">
          <nav className="flex flex-wrap items-center gap-x-6 gap-y-1">
            <a href="#/" className="text-lg font-bold">AI Video Editor Pro</a>
            <a href="#/" className="font-medium hover:underline">Dự án</a>
            <a href="#/phong-cach" className="font-medium hover:underline">Phong cách</a>
          </nav>
          {health && <span className="text-sm text-stone-600">Ổ đĩa còn trống {formatBytes(health.disk_free_bytes)}</span>}
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        {error && <Alert>{error}</Alert>}
        {health?.status === "degraded" && (
          <Alert>Máy chưa cài FFmpeg nên chưa xử lý được video. Xem cách cài trong README.md.</Alert>
        )}
        {page === "du-an" && id && tab === "ghep-canh" ? <MatchPage key={id} id={id} />
          : page === "du-an" && id && tab === "dung" ? <EditorPage key={id} id={id} />
          : page === "du-an" && id ? <ProjectPage key={id} id={id} health={health} />
          : page === "phong-cach" && id ? <StylePage key={id} id={id} />
          : page === "phong-cach" ? <StyleList />
          : <ProjectList />}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
