import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Alert } from "./Alert";
import { api, formatDuration, type AnimationKind, type Attr, type FontInfo, type Style, type StyleDNA, type TextStyle } from "./api";

const ANIMATIONS: Record<AnimationKind, string> = {
  none: "Hiện ngay", fade: "Mờ dần", scale_up: "Phóng to", scale_down: "Thu nhỏ", slide_up: "Trượt lên",
  slide_down: "Trượt xuống", slide_left: "Trượt sang trái", slide_right: "Trượt sang phải", blur: "Nhòe",
};
const TRANSITIONS = { cut: "Cắt thẳng", blur: "Lia nhòe", flash: "Chớp sáng", fade_black: "Tối dần" };
const number = (n: number, digits = 1) => n.toLocaleString("vi-VN", { maximumFractionDigits: digits });

export function StylePage({ id }: { id: string }) {
  const [style, setStyle] = useState<Style | null>(null);
  const [dna, setDna] = useState<StyleDNA | null>(null);
  const [name, setName] = useState("");
  const [fonts, setFonts] = useState<FontInfo[]>([]);
  const [selected, setSelected] = useState(0);
  const [text, setText] = useState("Nhà phố đẹp");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const show = (s: Style) => { setStyle(s); setDna(s.dna); setName(s.name); };
  useEffect(() => {
    Promise.all([api<Style>(`/styles/${id}`), api<FontInfo[]>("/fonts")])
      .then(([s, f]) => { show(s); setFonts(f); }, (e: Error) => setError(e.message));
  }, [id]);

  const dirty = style !== null && (dna !== style.dna || name.trim() !== style.name);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function run(work: () => Promise<void>) {
    setSaving(true);
    try {
      await work();
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
    setSaving(false);
  }
  const save = () => run(async () => show(await api<Style>(`/styles/${id}`, "PATCH", { name, dna })));
  const duplicate = () => run(async () => {
    const copy = await api<Style>(`/styles/${id}/duplicate`, "POST");
    location.hash = `#/phong-cach/${copy.id}`;
  });
  const remove = () => confirm(`Xóa phong cách "${style!.name}"? Không thể hoàn tác.`) && run(async () => {
    await api(`/styles/${id}`, "DELETE");
    location.hash = "#/phong-cach";
  });

  if (!style || !dna) {
    return error ? <Alert>{error}</Alert> : style ? <p>Phong cách này chưa phân tích xong.</p> : null;
  }
  const current = dna.text_styles[Math.min(selected, dna.text_styles.length - 1)];
  const edit = (change: Partial<TextStyle>) =>
    setDna({ ...dna, text_styles: dna.text_styles.map((t) => (t === current ? { ...t, ...change } : t)) });

  return (
    <>
      <style>{fonts.map((f) =>
        `@font-face{font-family:"ave-${f.id}";src:url(/api/fonts/${f.id});font-weight:${f.weights[0]} ${f.weights.at(-1)};}`).join("")}</style>
      <a href="#/phong-cach" className="text-sm font-medium text-teal-800 hover:underline">Tất cả phong cách</a>
      {error && <div className="mt-3"><Alert>{error}</Alert></div>}
      <div className="mt-2 mb-6 flex flex-wrap items-center gap-2">
        <input aria-label="Tên phong cách" className="field min-w-0 flex-1 basis-64 text-lg font-semibold" value={name} maxLength={120}
          onChange={(e) => setName(e.target.value)} />
        <button className="btn" disabled={!dirty || saving || !name.trim()} onClick={save}>Lưu thay đổi</button>
        <button className="btn-quiet" disabled={dirty || saving} title={dirty ? "Lưu thay đổi trước khi nhân bản" : undefined} onClick={duplicate}>Nhân bản</button>
        <button className="btn-quiet text-red-800" disabled={saving} onClick={remove}>Xóa</button>
      </div>

      <Rhythm dna={dna} />

      <h2 className="mt-8 mb-3 text-xl font-semibold">Kiểu chữ</h2>
      {!current ? <p>Không có kiểu chữ nào.</p> : (
        <div className="grid gap-6 lg:grid-cols-[17rem_1fr_16rem]">
          <ul className="flex gap-2 overflow-x-auto pb-2 lg:block lg:space-y-1 lg:overflow-visible">
            {dna.text_styles.map((t, i) => (
              <li key={t.id} className="shrink-0">
                <button aria-pressed={t === current} onClick={() => setSelected(i)}
                  className={`flex w-56 items-center gap-3 rounded-md p-2 text-left lg:w-full ${t === current ? "bg-teal-100" : "hover:bg-stone-200"}`}>
                  <span className="flex h-12 w-14 shrink-0 items-center justify-center overflow-hidden rounded bg-stone-700 text-2xl">
                    <span style={face(t, 24)}>Ag</span>
                  </span>
                  <span className="min-w-0 text-sm">
                    <span className="block font-medium break-words">{t.name}</span>
                    <span className="text-stone-600">{number(t.screen_time)} giây trên hình</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <Editor key={current.id} t={current} fonts={fonts} edit={edit}
            onDelete={() => {
              setDna({ ...dna, text_styles: dna.text_styles.filter((t) => t !== current) });
              setSelected(0);
            }} />
          <div className="space-y-4">
            <div>
              <Preview t={current} text={text} ratio={dna.aspect_ratio} />
              <label className="mt-2 block text-sm font-medium">Chữ xem thử
                <input className="field mt-1 text-base font-normal" value={text} onChange={(e) => setText(e.target.value)} />
              </label>
              <p className="mt-1 text-sm text-stone-600">Hình tĩnh, chưa có hiệu ứng chuyển động.</p>
            </div>
            <Evidence styleId={id} t={current} />
          </div>
        </div>
      )}
    </>
  );
}

function Rhythm({ dna }: { dna: StyleDNA }) {
  const facts: [string, ReactNode, number][] = [
    ["Độ dài mỗi cảnh", `Trung bình ${number(dna.average_shot.value)} giây (${number(dna.shot_length.value.low)} đến ${number(dna.shot_length.value.high)})`, dna.average_shot.confidence],
    ["Chuyển cảnh", dna.transitions.value.map((t) => `${TRANSITIONS[t.kind]} ${Math.round(t.share * 100)}%`).join(", ") || "Không có điểm cắt", dna.transitions.confidence],
    ["Thời lượng có chữ", `${Math.round(dna.text_coverage.value * 100)}%`, dna.text_coverage.confidence],
    ["Âm lượng tổng", dna.loudness.value === null ? "Không có tiếng" : `${number(dna.loudness.value)} LUFS`, dna.loudness.confidence],
    ["Màu chữ", <Swatches colors={dna.text_colors.value} />, dna.text_colors.confidence],
    ["Màu nền", <Swatches colors={dna.background_colors.value} />, dna.background_colors.confidence],
  ];
  return (
    <section>
      <h2 className="mb-3 text-xl font-semibold">Nhịp dựng và màu sắc</h2>
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        {facts.map(([label, value, confidence]) => (
          <div key={label}>
            <dt className="flex items-baseline justify-between gap-2 text-sm text-stone-600">{label}<Trust value={confidence} /></dt>
            <dd className="mt-0.5 font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {dna.notes.length > 0 && (
        <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-stone-700">
          {dna.notes.map((n) => <li key={n} className="break-words">{n}</li>)}
        </ul>
      )}
    </section>
  );
}

function Swatches({ colors }: { colors: string[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {colors.map((c, i) => <span key={i} title={c} aria-label={c} role="img" className="h-7 w-7 rounded border border-stone-400" style={{ background: c }} />)}
    </span>
  );
}

function Trust({ value, source }: { value: number; source?: Attr<unknown>["source"] }) {
  if (source === "user") return <span className="shrink-0 text-xs text-teal-800">bạn đã sửa</span>;
  return (
    <span className={`shrink-0 text-xs tabular-nums ${value < 0.5 ? "text-amber-800" : "text-stone-600"}`}>
      {value < 0.5 ? "nên kiểm tra, " : ""}tin cậy {Math.round(value * 100)}%
    </span>
  );
}

function face(t: TextStyle, px: number): CSSProperties {
  const gradient = t.gradient.value;
  const stroke = t.stroke.value;
  const shadow = t.shadow.value;
  return {
    fontFamily: `"ave-${t.font.value}"`,
    fontWeight: t.weight.value,
    letterSpacing: `${t.tracking.value}em`,
    ...(gradient
      ? {
          backgroundImage: `linear-gradient(${gradient.direction === "vertical" ? "180deg" : "90deg"}, ${gradient.start}, ${gradient.end})`,
          backgroundClip: "text",
          color: "transparent",
        }
      : { color: t.color.value }),
    ...(stroke ? { WebkitTextStroke: `${stroke.width * 2 * px}px ${stroke.color}`, paintOrder: "stroke fill" } : {}),
    ...(shadow > 0 && !gradient ? { textShadow: `0 ${0.04 * px}px ${0.12 * px}px rgb(0 0 0 / ${Math.min(1, shadow * 1.5)})` } : {}),
  };
}

function cased(text: string, letters: TextStyle["letter_case"]["value"]) {
  if (letters === "upper") return text.toLocaleUpperCase("vi");
  if (letters === "lower") return text.toLocaleLowerCase("vi");
  if (letters === "title") return text.replace(/\S+/g, (w) => w[0].toLocaleUpperCase("vi") + w.slice(1));
  return text;
}

function Preview({ t, text, ratio }: { t: TextStyle; text: string; ratio: number }) {
  const width = 256;
  const height = width / ratio;
  const px = t.size.value * height;
  return (
    <div className="relative overflow-hidden rounded-md bg-linear-to-b from-stone-500 to-stone-700" style={{ width, height }}>
      <div className="absolute w-max" style={{
        left: `${t.x.value * 100}%`, top: `${t.y.value * 100}%`, maxWidth: width * 0.92, textAlign: t.align.value,
        fontSize: px, lineHeight: t.line_height.value,
        transform: `translate(-50%, -50%) rotate(${t.rotation.value}deg)`,
      }}>
        <span style={face(t, px)}>{cased(text, t.letter_case.value)}</span>
      </div>
    </div>
  );
}

function Evidence({ styleId, t }: { styleId: string; t: TextStyle }) {
  const framed = t.samples.filter((s) => s.frame);
  return (
    <section>
      <h3 className="mb-2 font-semibold">Thấy trong video mẫu</h3>
      <ul className="grid grid-cols-3 gap-2">
        {framed.map((s) => (
          <li key={s.frame} className="text-xs">
            <span className="relative block overflow-hidden rounded">
              <img src={`/api/styles/${styleId}/frames/${s.frame}`} alt={`Khung hình có chữ ${s.text}`} loading="lazy" />
              <span className="absolute border-2 border-amber-400" style={{
                left: `${s.box[0] * 100}%`, top: `${s.box[1] * 100}%`, width: `${s.box[2] * 100}%`, height: `${s.box[3] * 100}%`,
              }} />
            </span>
            <span className="mt-1 block break-words">{s.word || s.text}</span>
            <span className="text-stone-600">{formatDuration(s.start)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Editor({ t, fonts, edit, onDelete }: {
  t: TextStyle; fonts: FontInfo[]; edit: (change: Partial<TextStyle>) => void; onDelete: () => void;
}) {
  const mine = <T,>(value: T): Attr<T> => ({ value, confidence: 1, source: "user" });
  const weights = fonts.find((f) => f.id === t.font.value)?.weights ?? [t.weight.value];

  const row = (label: string, attr: Attr<unknown>, control: ReactNode) => (
    <label className="block text-sm">
      <span className="flex items-baseline justify-between gap-2"><span className="font-medium">{label}</span><Trust value={attr.confidence} source={attr.source} /></span>
      <span className="mt-1 block">{control}</span>
    </label>
  );
  const numeric = (value: number, scale: number, min: number, max: number, step: number, change: (v: number) => void) => (
    <input type="number" className="field" min={min} max={max} step={step} defaultValue={Number((value * scale).toFixed(2))}
      onChange={(e) => {
        const v = e.target.valueAsNumber;
        if (v >= min && v <= max) change(v / scale);
      }} />
  );
  const choice = <V extends string>(value: V, options: Record<V, string>, change: (v: V) => void) => (
    <select className="field" value={value} onChange={(e) => change(e.target.value as V)}>
      {(Object.entries(options) as [V, string][]).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select>
  );
  const color = (value: string, label: string, change: (v: string) => void) => (
    <input type="color" aria-label={label} className="h-11 w-full rounded-md border border-stone-400 bg-white p-1" value={value} onChange={(e) => change(e.target.value)} />
  );
  const motion = (key: "animation_in" | "animation_out", label: string) => row(label, t[key], (
    <span className="grid grid-cols-[1fr_6rem] gap-2">
      {choice(t[key].value.kind, ANIMATIONS, (kind) =>
        edit({ [key]: mine({ ...t[key].value, kind, duration: kind === "none" ? 0 : t[key].value.duration || 0.3 }) }))}
      <input type="number" aria-label={`${label}: số giây`} className="field" min={0} max={5} step={0.05} disabled={t[key].value.kind === "none"}
        value={Number(t[key].value.duration.toFixed(2))}
        onChange={(e) => e.target.valueAsNumber >= 0 && e.target.valueAsNumber <= 5 &&
          edit({ [key]: mine({ ...t[key].value, duration: e.target.valueAsNumber }) })} />
    </span>
  ));

  return (
    <div className="min-w-0 space-y-5">
      <label className="block text-sm font-medium">Tên kiểu chữ
        <input className="field mt-1 text-base font-normal" defaultValue={t.name} maxLength={60}
          onChange={(e) => e.target.value.trim() && edit({ name: e.target.value })} />
      </label>
      <div className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
        {row("Font gần nhất", t.font, (
          <select className="field" value={t.font.value} onChange={(e) => {
            const font = fonts.find((f) => f.id === e.target.value)!;
            const weight = font.weights.reduce((a, b) => Math.abs(b - t.weight.value) < Math.abs(a - t.weight.value) ? b : a);
            edit({ font: mine(font.id), ...(weight !== t.weight.value ? { weight: mine(weight) } : {}) });
          }}>
            {fonts.map((f) => <option key={f.id} value={f.id}>{f.family}{f.italic ? " nghiêng" : ""}</option>)}
          </select>
        ))}
        {row("Độ đậm", t.weight, (
          <select className="field" value={t.weight.value} onChange={(e) => edit({ weight: mine(Number(e.target.value)) })}>
            {weights.map((w) => <option key={w}>{w}</option>)}
          </select>
        ))}
        {row("Cỡ chữ (% chiều cao hình)", t.size, numeric(t.size.value, 100, 0.5, 50, 0.1, (v) => edit({ size: mine(v) })))}
        {row("Giãn chữ (% cỡ chữ)", t.tracking, numeric(t.tracking.value, 100, -30, 100, 0.5, (v) => edit({ tracking: mine(v) })))}
        {row("Giãn dòng", t.line_height, numeric(t.line_height.value, 1, 0.3, 4, 0.05, (v) => edit({ line_height: mine(v) })))}
        {row("Kiểu viết", t.letter_case, choice(t.letter_case.value,
          { mixed: "Như câu thường", upper: "IN HOA", title: "Hoa Đầu Từ", lower: "chữ thường" }, (v) => edit({ letter_case: mine(v) })))}
        {row("Màu chữ", t.color, color(t.color.value, "Màu chữ", (v) => edit({ color: mine(v) })))}
        {row("Bóng đổ (%)", t.shadow, numeric(t.shadow.value, 100, 0, 100, 5, (v) => edit({ shadow: mine(v) })))}
        <Toggle label="Chuyển màu" attr={t.gradient} on={t.gradient.value !== null}
          change={(on) => edit({ gradient: mine(on ? { direction: "horizontal", start: t.color.value, end: "#ffffff" } : null) })}>
          {t.gradient.value && (
            <span className="grid grid-cols-[1fr_1fr_6rem] gap-2">
              {color(t.gradient.value.start, "Màu đầu", (start) => edit({ gradient: mine({ ...t.gradient.value!, start }) }))}
              {color(t.gradient.value.end, "Màu cuối", (end) => edit({ gradient: mine({ ...t.gradient.value!, end }) }))}
              <select aria-label="Hướng chuyển màu" className="field" value={t.gradient.value.direction}
                onChange={(e) => edit({ gradient: mine({ ...t.gradient.value!, direction: e.target.value as "horizontal" | "vertical" }) })}>
                <option value="horizontal">Ngang</option>
                <option value="vertical">Dọc</option>
              </select>
            </span>
          )}
        </Toggle>
        <Toggle label="Viền chữ" attr={t.stroke} on={t.stroke.value !== null}
          change={(on) => edit({ stroke: mine(on ? { color: "#000000", width: 0.05 } : null) })}>
          {t.stroke.value && (
            <span className="grid grid-cols-2 gap-2">
              {color(t.stroke.value.color, "Màu viền", (c) => edit({ stroke: mine({ ...t.stroke.value!, color: c }) }))}
              <input type="number" aria-label="Bề dày viền, % cỡ chữ" className="field" min={0} max={50} step={0.5}
                value={Number((t.stroke.value.width * 100).toFixed(1))}
                onChange={(e) => e.target.valueAsNumber >= 0 && e.target.valueAsNumber <= 50 &&
                  edit({ stroke: mine({ ...t.stroke.value!, width: e.target.valueAsNumber / 100 }) })} />
            </span>
          )}
        </Toggle>
        {row("Vị trí ngang (%)", t.x, numeric(t.x.value, 100, 0, 100, 1, (v) => edit({ x: mine(v) })))}
        {row("Vị trí dọc (%)", t.y, numeric(t.y.value, 100, 0, 100, 1, (v) => edit({ y: mine(v) })))}
        {row("Căn lề", t.align, choice(t.align.value, { left: "Trái", center: "Giữa", right: "Phải" }, (v) => edit({ align: mine(v) })))}
        {row("Góc nghiêng (độ)", t.rotation, numeric(t.rotation.value, 1, -180, 180, 1, (v) => edit({ rotation: mine(v) })))}
        {row("Lớp chữ", t.layer, choice(t.layer.value, { front: "Trước người", behind_person: "Sau lưng người" }, (v) => edit({ layer: mine(v) })))}
        {row("Cách hiện", t.reveal, choice(t.reveal.value, { line: "Cả cụm cùng lúc", word: "Từng từ" }, (v) => edit({ reveal: mine(v) })))}
        {motion("animation_in", "Hiệu ứng vào (giây)")}
        {motion("animation_out", "Hiệu ứng ra (giây)")}
      </div>
      <p className="text-sm text-stone-700">
        Mỗi cụm hiện {number(t.duration.value.low)} đến {number(t.duration.value.high)} giây, {number(t.words.value.low, 0)} đến {number(t.words.value.high, 0)} từ mỗi dòng.
      </p>
      <button className="btn-quiet -ml-3 text-red-800" onClick={onDelete}>Bỏ kiểu chữ này</button>
    </div>
  );
}

function Toggle({ label, attr, on, change, children }: {
  label: string; attr: Attr<unknown>; on: boolean; change: (on: boolean) => void; children: ReactNode;
}) {
  return (
    <div className="text-sm">
      <div className="flex items-baseline justify-between gap-2">
        <label className="flex items-center gap-2 font-medium">
          <input type="checkbox" className="h-4 w-4 accent-teal-800" checked={on} onChange={(e) => change(e.target.checked)} />{label}
        </label>
        <Trust value={attr.confidence} source={attr.source} />
      </div>
      <div className="mt-1">{children}</div>
    </div>
  );
}
