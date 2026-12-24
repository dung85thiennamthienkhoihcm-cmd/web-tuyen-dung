import { useEffect, useRef, useState } from "react";
import type { Message } from "./api";

const EXAMPLES = ["Đổi chữ giá sang màu vàng", "Cho tôi xuất hiện lại ở phần kết", "Đoạn nói về phòng khách chèn cảnh phòng khách", "Cắt khoảng lặng ở đoạn giữa"];

/** Nhắn tiếng Việt để sửa. target là phần đang chọn, để "chữ này" có nghĩa. */
export function Chat({ messages, target, onSend, onAnswer }: {
  messages: Message[]; target: string | null; onSend: (text: string) => Promise<boolean>; onAnswer: (id: number, answer: "confirm" | "drop") => Promise<unknown>;
}) {
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const latest = messages.at(-1);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [latest?.id, latest?.status, waiting]);

  async function submit(text: string) {
    if (!text.trim() || waiting) return;
    setWaiting(text);
    setDraft("");
    if (!await onSend(text)) setDraft(text);
    setWaiting("");
  }
  async function answer(id: number, choice: "confirm" | "drop") {
    setWaiting(" ");
    await onAnswer(id, choice);
    setWaiting("");
  }
  return (
    <section aria-label="Chat sửa video" className="rounded-md bg-white p-4">
      <h2 className="font-semibold">Nhắn để sửa</h2>
      <div ref={log} role="log" className="mt-2 max-h-72 space-y-2 overflow-y-auto">
        {!messages.length && !waiting && (
          <div>
            <p className="text-sm text-stone-700">Nhắn việc cần sửa bằng tiếng Việt. Mỗi tin nhắn hoàn tác được. Ví dụ:</p>
            {EXAMPLES.map((e) => <button key={e} type="button" className="btn-quiet -ml-3 block text-left text-teal-800" onClick={() => setDraft(e)}>{e}</button>)}
          </div>
        )}
        {messages.map((m) => m.role === "user" ? <Mine key={m.id} text={m.text} /> : (
          <div key={m.id} className="mr-6 text-sm">
            <p className={`break-words whitespace-pre-line ${m.status === "dropped" ? "text-stone-500" : ""}`}>{m.text}</p>
            {m.status === "refused" && <p className="mt-1 text-stone-600">Video chưa thay đổi.</p>}
            {m.status === "dropped" && <p className="mt-1 text-stone-600">Đã bỏ qua, video không đổi.</p>}
            {m.status === "pending" && (
              <div className="mt-2 flex gap-2">
                <button type="button" className="btn" disabled={!!waiting} onClick={() => answer(m.id, "confirm")}>Đồng ý sửa</button>
                <button type="button" className="btn-quiet" disabled={!!waiting} onClick={() => answer(m.id, "drop")}>Bỏ qua</button>
              </div>
            )}
          </div>
        ))}
        {waiting.trim() && <Mine text={waiting} />}
        {waiting && <p className="text-sm text-stone-600">Đang sửa</p>}
      </div>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(draft); }}>
        <input className="field min-w-0 flex-1" aria-label="Việc cần sửa" placeholder="Ví dụ: bỏ cảnh bếp" maxLength={500} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button className="btn shrink-0" disabled={!draft.trim() || !!waiting}>Gửi</button>
      </form>
      {target && <p className="mt-2 text-sm break-words text-stone-600">Đang chọn: {target}</p>}
    </section>
  );
}

const Mine = ({ text }: { text: string }) => <p className="ml-auto w-fit max-w-[85%] rounded-md bg-stone-200 px-3 py-2 text-sm break-words">{text}</p>;
