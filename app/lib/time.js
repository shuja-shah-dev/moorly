// All conversions go through Intl with an explicit IANA zone, never the browser's own zone unless asked.
const parts = (tz, ms) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(ms).map((p) => [p.type, p.value]));
export const localDate = (tz, ms) => { const p = parts(tz, ms); return `${p.year}-${p.month}-${p.day}`; };
export const localMinutes = (tz, ms) => { const p = parts(tz, ms); return +p.hour * 60 + +p.minute; };
export const hhmm = (tz, ms) => { const p = parts(tz, ms); return `${p.hour}:${p.minute}`; };
const offsetMin = (tz, ms) => { const p = parts(tz, ms); return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(ms / 60000) * 60000) / 60000; };
// The instant at which local midnight of `date` (YYYY-MM-DD) happens in `tz`.
export function zonedStart(date, tz) {
  const [y, m, d] = date.split('-').map(Number), guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMin(tz, guess) * 60000;
  t = guess - offsetMin(tz, t) * 60000;
  return t;
}
// The instant at which the wall clock in `tz` reads `date` + `minutes` after midnight (DST-aware, like zonedStart).
export function zonedInstant(date, minutes, tz) {
  const [y, m, d] = date.split('-').map(Number), guess = Date.UTC(y, m - 1, d, 0, minutes);
  let t = guess - offsetMin(tz, guess) * 60000;
  t = guess - offsetMin(tz, t) * 60000;
  return t;
}
export const fmtMinutes = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
export const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
export const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export const today = (tz = browserTz()) => localDate(tz, Date.now());
export const prettyDate = (date) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
export const weekStart = (date) => { const dow = (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7; return addDays(date, -dow); };
