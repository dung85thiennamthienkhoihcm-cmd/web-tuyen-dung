export function Progress({ label, value }: { label: string; value: number }) {
  const percent = Math.round(value * 100);
  return (
    <div className="mt-1">
      <span className="text-stone-700 tabular-nums">{label} {percent}%</span>
      <progress className="block h-2 w-full accent-teal-800" aria-label={label} max={100} value={percent} />
    </div>
  );
}
