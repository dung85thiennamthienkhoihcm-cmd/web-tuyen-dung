import assert from "node:assert/strict";
import { test } from "node:test";
import { NotUnderstood, understand } from "./chat.ts";
import { apply, build, EMPTY, retype, spans, toOutput, toSource, type Context, type Project } from "./edit.ts";
import { phrases, type Label, type Scene } from "./plan.ts";
import { silences, type Word } from "./speech.ts";
import { STYLES } from "./style.ts";

let clock = 0;
const say = (line: string): Word[] => { const w = line.split(" ").map((text) => ({ text, start: clock, end: (clock += 0.3) })); clock += 1; return w; }; // nghỉ 1 giây sau mỗi câu
const list = phrases(["chào mọi người mình ở bình thạnh", "bước vào bên trong là phòng khách rộng rãi", "phía sau là khu bếp đầy đủ nội thất", "giá bán chỉ sáu tỷ tám", "liên hệ ngay với mình nhé"].map(say));
const scene = (id: string, label: Label): Scene => ({ id, clip: `c${id}`, start: 0, end: 8, label, sure: true, quality: 0.5, thumb: "" });
const start: Project = { ...EMPTY, phrases: list };
const gaps = list.map((p): [number, number] => [p.words.at(-1)!.end + 0.2, p.words.at(-1)!.end + 0.85]);
const x: Context = { scenes: [scene("k", "living"), scene("b", "kitchen"), scene("s", "rooftop")], faces: [], gaps, length: clock, at: 0 };
const words = (p: Project) => p.phrases.map((f) => f.words.filter((w) => !w.look?.hidden).map((w) => w.text).join(" "));
const send = (text: string, p = start, at = 0) => understand(text, words(p), at, false).reduce((now, c) => apply(now, c, { ...x, at }).project, p);
const show = (p: Project) => build(p, x.scenes, [], clock);
const fails = (text: string, p = start) => assert.throws(() => send(text, p), NotUnderstood, text);

test("đổi giờ hai chiều quanh chỗ cắt", () => {
  const s = spans([[2, 3], [5, 6.5]], 10);
  assert.deepEqual(s.map((k) => [k.start, k.end, k.from]), [[0, 2, 0], [2, 4, 3], [4, 7.5, 6.5]]);
  for (const t of [0, 1.9, 2.5, 4.2, 7]) assert.ok(Math.abs(toOutput(s, toSource(s, t)) - t) < 1e-9);
  assert.equal(toOutput(s, 5.7), 4);
  assert.equal(spans([[1, 4], [2, 3]], 5).at(-1)!.end, 2); // chỗ cắt chồng nhau
});

test("cắt khoảng lặng: đủ lời, người dẫn khớp khẩu hình, hình phủ kín", () => {
  const p = send("cắt khoảng lặng"), b = show(p);
  assert.ok(Math.abs(clock - b.duration - 0.65 * gaps.length) < 0.2);
  assert.deepEqual(words(p), words(start));
  assert.equal(b.shots[0].start, 0);
  b.shots.forEach((s, i) => { if (i) assert.ok(Math.abs(s.start - b.shots[i - 1].end) < 1e-6); });
  assert.ok(Math.abs(b.shots.at(-1)!.end - b.duration) < 1e-6);
  for (const s of b.shots) if (s.source === "presenter") assert.ok(Math.abs(toSource(b.spans, (s.start + s.end) / 2) - s.from - (s.end - s.start) / 2) < 1e-6);
  fails("cắt khoảng lặng", p); // không còn gì để cắt
});

test("cắt theo giây bỏ đúng lời trong khoảng đó, cắt tiếp vẫn đúng chỗ", () => {
  const first = list[0].words, p = send(`cắt từ giây 0 đến giây ${(first[2].end).toFixed(1)}`);
  assert.equal(words(p)[0], "mình ở bình thạnh");
  const q = send("cắt từ giây 0 đến giây 1.2", p);
  assert.equal(words(q).at(-1), words(start).at(-1));
  assert.ok(Math.abs(show(q).duration - (clock - 0.9 - 1.2)) < 0.05);
  fails("cắt từ giây 0 đến giây 999");
  fails("cắt từ giây 500 đến giây 510");
});

test("sửa chữ: đổi đúng chữ, chữ nơi khác và lời giá giữ nguyên", () => {
  assert.equal(words(send("sửa chữ \"bình thạnh\" thành \"Quận 7\""))[0], "chào mọi người mình ở Quận 7");
  const p = send("chữ mở đầu thành: Nhà đẹp Bình Thạnh");
  assert.deepEqual(words(p), ["Nhà đẹp Bình Thạnh", ...words(start).slice(1)]);
  fails("đổi chữ \"thủ đức\" thành \"Quận 7\"");
  const cut = send("cắt khoảng lặng"), q = retype(cut, list[1].id, "một hai ba bốn", clock), a = q.phrases[1].words;
  assert.ok(Math.abs(a[0].start - list[1].words[0].start) < 1e-9 && a.at(-1)!.end <= list[1].words.at(-1)!.end + 0.05);
});

test("kiểu chữ: riêng một chỗ hoặc cả video, có giới hạn", () => {
  const p = send("đổi chữ giá sang màu đỏ và to lên");
  assert.ok(p.phrases[3].words.every((w) => w.look?.color === "#ff3b30" && w.look.size === 1.2));
  assert.ok(p.phrases[0].words.every((w) => !w.look));
  const all = send("chữ màu trắng hết", p);
  assert.equal(show(all).style.main.color, "#ffffff");
  assert.ok(all.phrases[3].words.every((w) => !w.look?.color && w.look?.size === 1.2));
  assert.equal(send("đổi từ khóa sang màu cam").look.color, "#ff9f0a");
  let big = start;
  for (let i = 0; i < 9; i++) big = send("chữ to lên", big);
  assert.equal(big.look.size, 2);
  for (const l of show(send("chữ lên trên cùng", big)).lines) assert.ok(l.y > 0.09 && l.y < 0.8);
  assert.equal(show(send("xóa hết chữ")).lines.length, 0);
  assert.deepEqual(send("làm giống video mẫu", all).look, EMPTY.look);
});

test("hình: chèn cảnh, bỏ cảnh, thiếu cảnh thì báo", () => {
  const row = (p: Project, i: number) => show(p).rows[i].shots.map((s) => s.scene ?? s.source);
  assert.equal(row(start, 2)[0], "b");
  assert.deepEqual(row(send("bỏ cảnh bếp"), 2), ["presenter"]);
  assert.equal(row(send("đoạn nói về giá chèn cảnh sân thượng"), 3)[0], "s");
  fails("đoạn cuối chèn cảnh phòng ngủ");
  fails("chèn cảnh bếp ở giây 500");
  assert.equal(show(send("chuyển cảnh cắt thẳng")).style.whip, 0);
});

test("chữ thêm: đúng lúc, sửa và xóa bằng lời, không đè mặt hay chữ khác, theo đúng chỗ khi cắt", () => {
  const p = send('thêm chữ "Giá 6,8 tỷ còn thương lượng cho khách thiện chí" ở giây 5'), all = send('thêm chữ "Hẻm xe hơi" từ giây 1 đến giây 3', p);
  assert.deepEqual(all.titles.map((t) => [t.start, t.length]), [[5, 3], [1, 2]]);
  assert.deepEqual(words(all), words(start));
  const faces = Array.from({ length: 30 }, (_, time) => ({ time, box: [0.3, 0.12, 0.7, 0.35] as [number, number, number, number] })), b = build(all, x.scenes, faces, clock);
  const extra = b.lines.slice(-4).filter((l) => l.words.every((w) => w.hot && w.start === l.words[0].start) && [5, 1].includes(l.words[0].start));
  assert.ok(extra.length >= 3); // câu dài tự xuống dòng
  for (const l of extra) {
    const half = b.style.accent.size * l.words[0].look!.size! * 0.6;
    if (b.shots.some((s) => s.source === "presenter" && s.start < l.end && s.end > l.words[0].start)) assert.ok(l.y - half > 0.35);
    assert.ok(l.y - half >= 0.09 && l.y + half <= 0.8 + 1e-9);
    for (const c of b.lines) if (!extra.includes(c) && c.words[0].start < l.end && c.end > l.words[0].start) assert.ok(Math.abs(c.y - l.y) > half);
  }
  assert.ok(b.lines.some((l) => l.words.some((w) => w.text === "6,8\u00a0tỷ"))); // số và đơn vị không tách dòng
  // Mặt ở giữa khung như clip thật: câu dài phải thu nhỏ để không đè chữ lời nói.
  const mid = build(p, x.scenes, faces.map((f) => ({ ...f, box: [0.45, 0.34, 0.62, 0.47] })), clock), long = mid.lines.filter((l) => l.words[0].look?.size);
  for (const l of long) for (const c of mid.lines) if (!long.includes(c) && c.words[0].start < l.end && c.end > l.words[0].start)
    assert.ok(Math.abs(c.y - l.y) >= mid.style.accent.size * l.words[0].look!.size! * 0.6 + mid.style.main.size * 0.6 - 1e-9);
  assert.equal(send('đổi chữ "hẻm xe hơi" thành "Hẻm 6 mét"', all).titles[1].text, "Hẻm 6 mét");
  assert.equal(send("chữ giá màu đỏ", all).titles[0].look?.color, "#ff3b30");
  assert.equal(send('xóa chữ "hẻm xe hơi"', all).titles.length, 1);
  const cut = send("cắt từ giây 0 đến giây 3", all);
  assert.deepEqual(show(cut).titles.map((t) => Math.round(t.start * 10) / 10), [2]);
  fails('thêm chữ "A" ở giây 900');
  fails(`thêm chữ "${"a ".repeat(60)}" ở giây 1`);
});

test("chữ sau lưng người: chỉ chữ thêm, nằm ngang đỉnh đầu, đưa ra trước lại né mặt", () => {
  const faces = Array.from({ length: 30 }, (_, time) => ({ time, box: [0.4, 0.34, 0.6, 0.47] as [number, number, number, number] }));
  const p = send('thêm chữ "Bình Thạnh" sau lưng người ở giây 0'), rows = (q: Project) => build(q, x.scenes, faces, clock).lines.filter((l) => l.words[0].look?.size);
  assert.equal(p.titles[0].look?.behind, true);
  const low = rows(p).at(-1)!, half = STYLES.m1.accent.size * low.words[0].look!.size! * 0.6;
  assert.ok(low.behind && low.y < 0.34 && low.y + half > 0.34);
  const q = send("đưa chữ bình thạnh ra trước người", p);
  assert.ok(rows(q).every((l) => !l.behind && l.y + half * 0.8 <= 0.34));
  assert.equal(send("đưa chữ ra sau lưng người", q).titles[0].look?.behind, true);
});

test("việc bản điện thoại chưa có thì nói rõ, không sửa gì", () => {
  for (const t of ["chuyển cảnh chớp sáng", "đưa chữ ra sau lưng người", "đổi tiêu đề sang màu đỏ", "thêm nhạc nền", "abc xyz"]) fails(t);
});

test("tìm khoảng lặng: chừa hơi thở, bỏ qua khi tiếng nền to", () => {
  const make = (noise: number) => Float32Array.from({ length: 16000 * 8 }, (_, i) => { const t = i / 16000; return (t > 1 && t < 3) || (t > 4 && t < 6) || (t > 6.3 && t < 7.8) ? Math.sin(i / 5) * 0.3 : Math.sin(i / 7) * noise; });
  const found = silences(make(0.001));
  assert.equal(found.length, 2); // nghỉ 0,3 giây thì giữ
  assert.ok(found[0][0] === 0 && Math.abs(found[0][1] - 0.85) < 0.04 && Math.abs(found[1][0] - 3.2) < 0.04 && Math.abs(found[1][1] - 3.85) < 0.04);
  assert.equal(silences(make(0.1)).length, 0);
  assert.equal(silences(new Float32Array(16000)).length, 0);
});
