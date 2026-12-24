import assert from "node:assert/strict";
import { test } from "node:test";
import { phrases, plan, rewrite, type Label, type Scene } from "./plan.ts";
import { captions, split, timed, type Word } from "./speech.ts";
import { arrange, STYLES, whips, type Face } from "./style.ts";

let clock = 0;
const say = (text: string): Word[] => text.split(" ").map((t) => ({ text: t, start: clock, end: (clock += 0.3) }));
const talk = (...lines: string[]) => { clock = 0; return phrases(lines.map(say)); };
const scene = (id: string, label: Label, start = 0, end = 6, sure = true): Scene => ({ id, clip: `clip-${id}`, start, end, label, sure, quality: 0.5, thumb: "" });
const LINES = ["chào mọi người hôm nay mình dẫn mọi người đi xem nhà", "mặt tiền nhà rộng năm mét thiết kế hiện đại trước nhà là hẻm xe hơi",
  "bước vào bên trong là phòng khách rộng rãi", "phía sau là khu bếp đầy đủ nội thất", "giá bán chỉ sáu tỷ tám sổ hồng riêng", "liên hệ ngay với mình nhé"];

test("một hơi nói nhắc hai nơi thì tách làm hai câu", () => {
  const text = talk(...LINES).map((p) => p.words.map((w) => w.text).join(" "));
  assert.equal(text[1], "mặt tiền nhà rộng năm mét thiết kế hiện đại");
  assert.equal(text[2], "trước nhà là hẻm xe hơi");
  assert.equal(text.join(" "), LINES.join(" "));
});

test("cảnh khớp lời, phần còn lại giữ người dẫn, hình phủ kín", () => {
  const list = talk(...LINES), scenes = [scene("a", "facade"), scene("b", "street"), scene("c", "living"), scene("d", "bathroom")];
  const rows = plan(list, scenes, {}, clock + 1);
  const shown = rows.map((r) => r.shots[0].scene ?? "nguoi");
  assert.deepEqual(shown, ["nguoi", "a", "b", "c", "nguoi", "nguoi", "nguoi"]);
  const shots = rows.flatMap((r) => r.shots);
  assert.equal(shots[0].start, 0);
  assert.equal(shots.at(-1)!.end, clock + 1);
  shots.slice(1).forEach((s, i) => assert.ok(Math.abs(s.start - shots[i].end) < 1e-9));
  for (const s of shots) if (s.source === "presenter") assert.equal(s.from, s.start); // khớp khẩu hình
    else { const c = scenes.find((x) => x.id === s.scene)!; assert.ok(s.from >= c.start && s.from + s.end - s.start <= c.end + 0.05); }
});

test("lựa chọn của người dùng thắng; cảnh chưa chắc chỉ dùng khi hết cách", () => {
  const list = talk(...LINES), scenes = [scene("a", "living", 0, 6, false), scene("b", "living"), scene("c", "kitchen", 0, 6, false)];
  const id = (part: string) => list.find((p) => p.words.map((w) => w.text).join(" ").includes(part))!.id;
  const rows = plan(list, scenes, { [id("bếp")]: "presenter", [id("giá")]: "c" }, clock);
  const at = (part: string) => rows.find((r) => r.id === id(part))!;
  assert.equal(at("phòng khách").shots[0].scene, "b");
  assert.equal(at("bếp").shots[0].source, "presenter");
  assert.equal(at("giá").shots[0].scene, "c");
  const short = plan(list, [scene("ngan", "kitchen", 0, 0.8), scene("sai", "kitchen", 0, 6, false)], {}, clock).find((r) => r.id === id("bếp"))!;
  assert.deepEqual(short.shots.map((s) => s.scene), ["ngan", undefined]);
  assert.match(plan(list, scenes, {}, clock).find((r) => r.id === id("bếp"))!.reason, /chưa chắc/);
});

test("sửa chữ không làm lệch khoảng thời gian của câu", () => {
  const p = talk(...LINES)[3], q = rewrite(p, "Vào trong là PHÒNG KHÁCH");
  assert.equal(q.words[0].start, p.words[0].start);
  assert.ok(Math.abs(q.words.at(-1)!.end - p.words.at(-1)!.end) < 1e-9);
  assert.deepEqual(q.words.filter((w) => w.hot).map((w) => w.text), ["PHÒNG", "KHÁCH"]);
  assert.equal(rewrite(p, "  "), p);
});

test("tách tiếng ở chỗ nghỉ, không mất phần có tiếng", () => {
  const audio = new Float32Array(16000 * 10);
  for (let i = 0; i < audio.length; i++) { const t = i / 16000; audio[i] = (t > 1 && t < 4) || (t > 5 && t < 9) ? Math.sin(i / 5) * 0.3 : Math.sin(i / 7) * 0.001; }
  const pieces = split(audio);
  assert.equal(pieces.length, 2);
  assert.ok(pieces[0].start <= 1 && pieces[0].end >= 4 && pieces[1].start <= 5 && pieces[1].end >= 9);
  const words = timed("một hai ba bốn năm", pieces[0]);
  assert.ok(Math.abs(words[0].start - 1) < 0.1 && words.every((w, i) => !i || w.start > words[i - 1].start));
  assert.deepEqual(captions([words]).map((c) => c.length), [3, 2]);
  assert.equal(split(new Float32Array(16000)).length, 0);
});

test("chữ né mặt người dẫn, vẫn trong vùng an toàn, và không né khi đang chiếu cảnh nhà", () => {
  const list = talk(...LINES), rows = plan(list, [scene("a", "facade"), scene("c", "living")], {}, clock), shots = rows.flatMap((r) => r.shots);
  const faces: Face[] = Array.from({ length: Math.ceil(clock) + 1 }, (_, time) => ({ time, box: [0.3, 0.42, 0.7, 0.62] }));
  for (const style of Object.values(STYLES)) for (const move of [-0.3, 0, 0.3]) for (const line of arrange(list.map((p) => p.words), shots, faces, style, move)) {
    const half = (line.words.some((w) => w.hot) ? Math.max(style.accent.size, style.main.size) : style.main.size) * 0.6;
    assert.ok(line.y - half >= 0.09 - 1e-9 && line.y + half <= 0.8 + 1e-9);
    const person = shots.some((s) => s.source === "presenter" && s.start < line.end && s.end > line.words[0].start);
    if (person) assert.ok(line.y - half >= 0.62 || line.y + half <= 0.42);
    else if (move === 0) assert.ok(Math.abs(line.y - Math.min(style.y, 0.8 - half)) < 1e-9);
  }
  assert.equal(whips(shots, 1).length, shots.slice(1).filter((s, i) => s.source !== shots[i].source).length);
  assert.equal(whips(shots, 0).length, 0);
});
