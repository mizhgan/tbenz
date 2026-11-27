import { formatMoscowDate } from './moscowTime';

// A matched source can stop delivering while keeping its last reading on
// record. The backend flags each source with `stale` (no new reading for two
// hours - sberazs has been serving a 2GIS captcha since 2026-11-20) and
// `contributing` (fresh, but nothing current to say - alfabank still polls
// every 15 minutes while every one of its fuel statuses has been no_data
// since its transactions froze). Neither should render as a live green
// reading; both are shown as "no data" plus a note saying why.
export function sourceStatus(source) {
  if (!source) return 'no_data';
  if (source.stale || source.contributing === false) return 'no_data';
  return source.status || 'no_data';
}

export function sourceNote(source) {
  if (!source) return null;
  if (source.stale) {
    return source.lastSeenAt ? `нет данных с ${formatMoscowDate(source.lastSeenAt)}` : 'нет данных';
  }
  if (source.contributing === false) return 'нет актуальных данных';
  return null;
}

export function isSourceActive(source) {
  return Boolean(source) && !source.stale && source.contributing !== false;
}
