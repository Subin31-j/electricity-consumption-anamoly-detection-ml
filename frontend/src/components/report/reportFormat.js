/** Formatting helpers for the consumer report. Never invent values. */

export const NOT_PROVIDED = 'Not Provided';

const LOCALE = 'en-GB';

function toDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "12 May 2024" */
export function fmtDate(iso) {
  const d = toDate(iso);
  return d ? d.toLocaleDateString(LOCALE, { day: '2-digit', month: 'short', year: 'numeric' }) : '-';
}

/** "12 May 2024, 20:00" */
export function fmtDateTime(iso) {
  const d = toDate(iso);
  if (!d) return '-';
  return `${fmtDate(iso)}, ${d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

/** Readable kWh: 2 decimals below 10, 1 below 1000, none above. */
export function fmtKwh(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '-';
  const n = Number(value);
  const decimals = Math.abs(n) >= 1000 ? 0 : Math.abs(n) >= 10 ? 1 : 2;
  return n.toLocaleString(LOCALE, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function fmtInt(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '-';
  return Number(value).toLocaleString(LOCALE);
}

export function fmtSigned(value, digits = fmtKwh) {
  if (value === null || value === undefined) return '-';
  const s = digits(Math.abs(value));
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${s}`;
}

/** Value or the explicit "Not Provided" placeholder. */
export function orNP(value) {
  return value === null || value === undefined || value === '' ? NOT_PROVIDED : value;
}
