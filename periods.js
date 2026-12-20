import { UserError } from './errors.js';
export const periods = ['Daily', 'Weekly', 'Monthly', 'Annual', 'Custom'];
const date = day => new Date(day + 'T00:00:00Z');
const iso = value => value.toISOString().slice(0, 10);
const step = (day, n) => iso(new Date(+date(day) + n * 86400000));

export function validDay(day) {
  return /^[1-9]\d{3}-\d\d-\d\d$/.test(day) && Number.isFinite(+date(day)) && iso(date(day)) === day;
}

export function periodRange(type, anchor, end = anchor) {
  if (!validDay(anchor) || (type === 'Custom' && (!validDay(end) || end < anchor))) {
    throw new UserError('Use valid YYYY-MM-DD dates with the start on or before the end.');
  }
  if (type === 'Custom') return { type, start: anchor, end };
  const d = date(anchor);
  const year = d.getUTCFullYear();
  if (type === 'Annual') return { type, start: year + '-01-01', end: year + '-12-31' };
  if (type === 'Monthly') return { type, start: anchor.slice(0, 7) + '-01',
    end: iso(new Date(Date.UTC(year, d.getUTCMonth() + 1, 0))) };
  if (type === 'Weekly') {
    const start = step(anchor, -((d.getUTCDay() + 6) % 7));
    const last = step(start, 6);
    if (!validDay(start) || !validDay(last)) throw new UserError('Week outside the supported date range.');
    return { type, start, end: last };
  }
  return { type: 'Daily', start: anchor, end: anchor };
}

export function adjacentPeriod({ type, start, end }, direction) {
  if (type !== 'Custom') return periodRange(type, direction < 0 ? step(start, -1) : step(end, 1));
  const offset = direction * ((date(end) - date(start)) / 86400000 + 1);
  return periodRange(type, step(start, offset), step(end, offset));
}

export function periodLabel({ type, start, end }) {
  const format = day => date(day).toLocaleDateString('en-IN', {
    timeZone: 'UTC', year: 'numeric', month: type === 'Monthly' ? 'long' : 'short',
    day: type === 'Monthly' ? undefined : 'numeric',
  });
  if (type === 'Annual') return start.slice(0, 4);
  if (type === 'Monthly' || start === end) return format(start);
  return format(start) + ' – ' + format(end);
}
