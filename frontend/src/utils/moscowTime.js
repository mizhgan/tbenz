// Every timestamp in this app describes the same Moscow-time data: report
// buckets, the heatmap's weekday/hour grid, outage hours and the presets are
// all computed in Europe/Moscow on the backend. Formatting those instants
// with the browser's own locale/timezone (toLocaleString without an explicit
// timeZone) silently shifted every label for anyone not sitting in Moscow -
// e.g. a "00:00" bucket rendering as "21:00" the previous day.
//
// The helpers below are the single place that decides how a timestamp is
// spelled. Moscow has had a fixed UTC+3 offset with no DST since 2014, but
// Intl still gets it right (and would keep being right if that ever
// changed), so everything goes through `timeZone: 'Europe/Moscow'`.
const TZ = 'Europe/Moscow';

function toDate(value) {
  return value instanceof Date ? value : new Date(value);
}

export function formatMoscow(value, options = {}) {
  return toDate(value).toLocaleString('ru-RU', { timeZone: TZ, ...options });
}

export function formatMoscowDate(value, options = {}) {
  return toDate(value).toLocaleDateString('ru-RU', { timeZone: TZ, ...options });
}

export function formatMoscowTime(value, options = {}) {
  return toDate(value).toLocaleTimeString('ru-RU', { timeZone: TZ, ...options });
}

// Moscow wall-clock hour (0-23) of an instant - for axes that bucket by hour
// of day.
export function moscowHour(value) {
  return Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(toDate(value))
  );
}

// "YYYY-MM-DDTHH:mm" in Moscow time, the exact shape a <input type=
// "datetime-local"> expects. Using this (instead of local getters) means the
// picker shows Moscow wall time even for a visitor in another timezone.
export function toMoscowInputValue(value) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(toDate(value));
  // sv-SE gives "YYYY-MM-DD HH:mm" - the picker wants a "T".
  return parts.replace(' ', 'T');
}

// The first Moscow midnight strictly after `value`, and the one `days` later -
// used by the reliability ribbons/cards to place their day-boundary ticks at
// Moscow midnights instead of the visitor's own local ones.
export function nextMoscowMidnight(value) {
  const date = toDate(value);
  const [year, month, day] = new Intl.DateTimeFormat('sv-SE', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(date)
    .split('-')
    .map(Number);
  const midnight = Date.UTC(year, month - 1, day) - 3 * 60 * 60 * 1000;
  const next = midnight > date.getTime() ? midnight : midnight + 24 * 60 * 60 * 1000;
  return new Date(next);
}

export function addMoscowDays(value, days) {
  return new Date(toDate(value).getTime() + days * 24 * 60 * 60 * 1000);
}

// Parses "<input type=datetime-local>" text as Moscow wall time. Returns NaN
// for unparseable input, which every caller already guards against.
export function fromMoscowInputValue(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(text || '');
  if (!match) return NaN;
  const [, year, month, day, hour, minute] = match;
  // Moscow is UTC+3 all year (no DST since 2014) - same fixed-offset shortcut
  // utils/reportPeriods.js uses to build the calendar presets.
  return Date.UTC(+year, +month - 1, +day, +hour, +minute) - 3 * 60 * 60 * 1000;
}
