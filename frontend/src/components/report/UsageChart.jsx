import { useMemo } from 'react';
import { fmtDate, fmtInt, fmtKwh } from './reportFormat';

/*
 * Print-safe usage chart drawn as a scalable SVG (viewBox), so it keeps its
 * proportions on screen and in Chrome's print/PDF output without relying on
 * resize observers. Top panel: usage per day/week (neutral line). Bottom
 * panel: unusual readings in that period (accent bars) on the same time axis.
 */
const W = 760;
const H = 300;
const M = { left: 52, right: 14, top: 14 };
const TOP_H = 176;
const GAP = 26;
const BOT_H = 50;
const AXIS_Y = M.top + TOP_H + GAP + BOT_H;

function niceMax(v) {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * p;
}

function monthTicks(t0, t1) {
  const span = (t1 - t0) / 86400000;
  const ticks = [];
  if (span <= 14) {
    for (let t = t0; t <= t1; t += 86400000) ticks.push({ t, label: fmtDate(t).slice(0, 6) });
    return ticks;
  }
  if (span <= 70) {
    for (let t = t0; t <= t1; t += 7 * 86400000) ticks.push({ t, label: fmtDate(t).slice(0, 6) });
    return ticks;
  }
  const step = span > 800 ? 3 : 1;
  const d = new Date(t0);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  if (d.getTime() < t0) d.setMonth(d.getMonth() + 1);
  while (d.getTime() <= t1) {
    const label = d.toLocaleDateString('en-GB', { month: 'short' }) + (d.getMonth() === 0 || ticks.length === 0 ? ` ${d.getFullYear()}` : '');
    ticks.push({ t: d.getTime(), label });
    d.setMonth(d.getMonth() + step);
  }
  return ticks;
}

export function UsageChart({ series, topDays = [] }) {
  const model = useMemo(() => {
    const pts = (series?.points || []).map((p) => ({ ...p, t: new Date(`${p.date}T00:00:00`).getTime() }));
    if (pts.length < 2) return null;
    const t0 = pts[0].t;
    const t1 = pts[pts.length - 1].t;
    const innerW = W - M.left - M.right;
    const x = (t) => M.left + ((t - t0) / (t1 - t0 || 1)) * innerW;
    const yMax = niceMax(Math.max(...pts.map((p) => p.total_kwh)));
    const y = (v) => M.top + TOP_H - (v / yMax) * TOP_H;
    const uMax = Math.max(1, ...pts.map((p) => p.unusual));
    const barBase = M.top + TOP_H + GAP + BOT_H;
    const bh = (v) => (v / uMax) * BOT_H;
    const colW = Math.max(1, innerW / pts.length);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.total_kwh).toFixed(1)}`).join('');
    const area = `${line}L${x(t1).toFixed(1)},${y(0)}L${x(t0).toFixed(1)},${y(0)}Z`;
    const topSet = new Set(topDays.map((d) => d.date));
    return { pts, x, y, yMax, bh, barBase, colW, line, area, uMax, topSet, ticks: monthTicks(t0, t1) };
  }, [series, topDays]);

  if (!model) {
    return <p className="rpt-muted">Not enough dated readings to draw a usage chart.</p>;
  }

  const { pts, x, y, yMax, bh, barBase, colW, line, area, uMax, topSet, ticks } = model;
  const unit = series.unit;
  const per = series.granularity === 'week' ? 'Week starting' : '';
  const daysWithUnusual = pts.filter((p) => p.unusual > 0).length;
  const highlighted = pts.filter((p) => topSet.has(p.date));
  const peak = Math.max(...pts.map((p) => p.total_kwh));
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);

  return (
    <figure className="rpt-chart">
      <svg
        viewBox={`0 0 ${W} ${H + 22}`}
        role="img"
        aria-label={`Electricity use per ${series.granularity} from ${fmtDate(pts[0].date)} to ${fmtDate(pts[pts.length - 1].date)}, highest ${fmtKwh(peak)} ${unit}. ${daysWithUnusual} of ${pts.length} periods contain at least one unusual reading.`}
        preserveAspectRatio="xMidYMid meet"
      >
        {/* Y grid + labels (usage panel) */}
        {yTicks.map((v) => (
          <g key={`y${v}`}>
            <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} className="rpt-grid" />
            <text x={M.left - 6} y={y(v) + 3} textAnchor="end" className="rpt-axis">{fmtKwh(v)}</text>
          </g>
        ))}
        <text x={12} y={M.top + TOP_H / 2} transform={`rotate(-90 12 ${M.top + TOP_H / 2})`} textAnchor="middle" className="rpt-axis-title">
          {unit}
        </text>

        <path d={area} className="rpt-area" />
        <path d={line} className="rpt-line" />
        {highlighted.map((p) => (
          <circle key={`top${p.date}`} cx={x(p.t)} cy={y(p.total_kwh)} r={4} className="rpt-dot" />
        ))}

        {/* Unusual-readings panel */}
        <line x1={M.left} x2={W - M.right} y1={barBase} y2={barBase} className="rpt-axis-line" />
        <text x={M.left - 6} y={barBase - BOT_H + 4} textAnchor="end" className="rpt-axis">{fmtInt(uMax)}</text>
        <text x={M.left - 6} y={barBase} textAnchor="end" className="rpt-axis">0</text>
        <text x={M.left} y={barBase - BOT_H - 6} className="rpt-axis-title">Unusual readings</text>
        {pts.map((p) =>
          p.unusual > 0 ? (
            <rect key={`b${p.date}`} x={x(p.t) - Math.max(0.6, colW * 0.35)} y={barBase - bh(p.unusual)} width={Math.max(1.2, colW * 0.7)} height={bh(p.unusual)} className="rpt-bar" />
          ) : null
        )}

        {/* X axis */}
        {ticks.map((tk) => (
          <g key={`x${tk.t}`}>
            <line x1={x(tk.t)} x2={x(tk.t)} y1={AXIS_Y} y2={AXIS_Y + 4} className="rpt-axis-line" />
            <text x={x(tk.t)} y={AXIS_Y + 16} textAnchor="middle" className="rpt-axis">{tk.label}</text>
          </g>
        ))}

        {/* Hover targets with native tooltips */}
        {pts.map((p) => (
          <rect key={`h${p.date}`} x={x(p.t) - colW / 2} y={M.top} width={colW} height={AXIS_Y - M.top} className="rpt-hover">
            <title>{`${per ? `${per} ` : ''}${fmtDate(p.date)}: ${fmtKwh(p.total_kwh)} kWh from ${fmtInt(p.readings)} readings; ${fmtInt(p.unusual)} unusual`}</title>
          </rect>
        ))}
      </svg>
      <figcaption className="rpt-legend">
        <span><i className="lg-line" aria-hidden="true" /> Electricity used ({unit})</span>
        <span><i className="lg-bar" aria-hidden="true" /> Number of unusual readings in that {series.granularity}</span>
        {highlighted.length > 0 && <span><i className="lg-dot" aria-hidden="true" /> {series.granularity === 'week' ? 'Weeks' : 'Dates'} with the most unusual readings</span>}
      </figcaption>
    </figure>
  );
}

export default UsageChart;
