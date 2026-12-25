const W = 520;
const H = 240;
const PAD = { top: 16, right: 12, bottom: 36, left: 52 };
const iw = W - PAD.left - PAD.right;
const ih = H - PAD.top - PAD.bottom;

/** A round step (1, 2, 2.5 or 5 times a power of ten) that splits 0..max into about four parts. */
const niceStep = (max: number) => {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= raw) ?? 10) * p;
};
function axis(values: number[]) {
  const step = niceStep(Math.max(1, ...values));
  const hi = Math.ceil(Math.max(1, ...values) / step) * step;
  const sy = (v: number) => PAD.top + ih - (v / hi) * ih;
  const ticks = Array.from({ length: Math.round(hi / step) + 1 }, (_, i) => i * step);
  return { sy, ticks };
}
const Grid = ({ ticks, sy, unit }: { ticks: number[]; sy: (v: number) => number; unit: string }) =>
  ticks.map((t) => (
    <g key={t}>
      <line x1={PAD.left} x2={W - PAD.right} y1={sy(t)} y2={sy(t)} stroke="currentColor" strokeOpacity={0.15} />
      <text x={PAD.left - 8} y={sy(t) + 4} textAnchor="end" fontSize={13} fill="currentColor">
        {`${t}${unit}`}
      </text>
    </g>
  ));

/** Bars from zero, one per label, drawn on the server. One series: one colour, no legend; the title says what it is. */
export function BarChart({
  points,
  label,
  unit,
}: {
  points: { label: string; value: number; note: string }[];
  label: string;
  unit: string;
}) {
  if (!points.length) return <p className="text-sm text-zinc-600 dark:text-zinc-400">No ships berthed in this period.</p>;
  const { sy, ticks } = axis(points.map((p) => p.value));
  const slot = iw / points.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="w-full text-zinc-500">
      <Grid ticks={ticks} sy={sy} unit={unit} />
      {points.map((p, i) => {
        const top = sy(p.value);
        return (
          <g key={p.label}>
            <rect
              x={PAD.left + i * slot + 2}
              y={top}
              width={Math.max(2, slot - 4)}
              height={PAD.top + ih - top}
              rx={3}
              className="fill-sky-700 dark:fill-sky-400"
            >
              <title>{`${p.label}: ${p.note}`}</title>
            </rect>
            {points.length <= 10 || i % 2 === 0 ? (
              <text x={PAD.left + i * slot + slot / 2} y={H - PAD.bottom + 16} fontSize={13} fill="currentColor" textAnchor="middle">
                {p.label}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/** A line over time from zero, with a dot per point for hover. */
export function LineChart({
  points,
  label,
  unit,
}: {
  points: { at: string; label: string; value: number }[];
  label: string;
  unit: string;
}) {
  if (points.length < 2) return <p className="text-sm text-zinc-600 dark:text-zinc-400">The trend appears after a few hours of data.</p>;
  const { sy, ticks } = axis(points.map((p) => p.value));
  const sx = (i: number) => PAD.left + (i / (points.length - 1)) * iw;
  const every = Math.ceil(points.length / 5);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} className="w-full text-zinc-500">
      <Grid ticks={ticks} sy={sy} unit={unit} />
      <polyline
        fill="none"
        strokeWidth={2}
        className="stroke-sky-700 dark:stroke-sky-400"
        points={points.map((p, i) => `${sx(i)},${sy(p.value)}`).join(" ")}
      />
      {points.map((p, i) => (
        <g key={p.at}>
          <circle cx={sx(i)} cy={sy(p.value)} r={points.length > 60 ? 2 : 4} className="fill-sky-700 dark:fill-sky-400">
            <title>{`${p.label}: ${p.value}${unit}`}</title>
          </circle>
          {i % every === 0 ? (
            <text x={sx(i)} y={H - PAD.bottom + 16} fontSize={13} fill="currentColor" textAnchor="middle">
              {p.label.slice(0, 6)}
            </text>
          ) : null}
        </g>
      ))}
    </svg>
  );
}
