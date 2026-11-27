// Report periods: calendar-aligned presets (Сегодня/Вчера/эта и прошлая
// неделя, этот и прошлый месяц) alongside the original rolling ones
// (last 24h/7d/30d/90d) and a fully custom range.
//
// Everything calendar-based is computed in Europe/Moscow, the timezone every
// report bucket and heatmap cell on the backend already uses - otherwise a
// visitor browsing from another timezone would see "Сегодня" start at their
// own midnight while the data is chopped into Moscow days.
//
// Moscow has had a fixed UTC+3 offset with no DST since 2014, so plain
// arithmetic with a literal offset is exact here (same shortcut the backend
// already takes - see metricsService.js's MOSCOW_OFFSET_MS).
const MSK_OFFSET_MS = 3 * 60 * 60 * 1000;

function mskParts(ms) {
  const d = new Date(ms + MSK_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(), // 0-based
    day: d.getUTCDate(),
    weekday: d.getUTCDay(), // 0=Sun..6=Sat
  };
}

function mskMidnight(year, month, day) {
  return Date.UTC(year, month, day) - MSK_OFFSET_MS;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Monday 00:00 (Moscow) of the week containing `ms`.
function mskWeekStart(ms) {
  const { year, month, day, weekday } = mskParts(ms);
  const sinceMonday = (weekday + 6) % 7; // Mon=0 .. Sun=6
  return mskMidnight(year, month, day) - sinceMonday * DAY_MS;
}

function mskMonthStart(ms) {
  const { year, month } = mskParts(ms);
  return mskMidnight(year, month, 1);
}

function mskNextMonthStart(ms) {
  const { year, month } = mskParts(ms);
  return mskMidnight(year, month + 1, 1);
}

/**
 * The period a preset stands for right now. `partial: true` means the range
 * ends "now" rather than at a closed boundary - those are the ones whose
 * comparison has to be cut to the same elapsed time (see previousRangeFor).
 */
export function presetRange(key, nowMs = Date.now()) {
  const todayStart = mskMidnight(mskParts(nowMs).year, mskParts(nowMs).month, mskParts(nowMs).day);
  switch (key) {
    case 'today':
      return { fromMs: todayStart, toMs: nowMs, partial: true };
    case 'yesterday':
      return { fromMs: todayStart - DAY_MS, toMs: todayStart, partial: false };
    case 'thisWeek': {
      const start = mskWeekStart(nowMs);
      return { fromMs: start, toMs: nowMs, partial: true };
    }
    case 'lastWeek': {
      const start = mskWeekStart(nowMs);
      return { fromMs: start - 7 * DAY_MS, toMs: start, partial: false };
    }
    case 'thisMonth': {
      const start = mskMonthStart(nowMs);
      return { fromMs: start, toMs: nowMs, partial: true };
    }
    case 'lastMonth': {
      const start = mskMonthStart(nowMs);
      return { fromMs: mskMonthStart(start - DAY_MS), toMs: start, partial: false };
    }
    case '24h':
    case '7d':
    case '30d':
    case '90d': {
      const hours = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30, '90d': 24 * 90 }[key];
      return { fromMs: nowMs - hours * 60 * 60 * 1000, toMs: nowMs, partial: true };
    }
    default:
      return null;
  }
}

/**
 * Where an unfinished calendar period ends - the chart draws up to here even
 * though data only exists up to "now". null for periods that don't need it
 * (closed calendar presets and rolling windows end where their data ends).
 */
export function periodEndFor(key, fromMs) {
  switch (key) {
    case 'today':
      return fromMs + DAY_MS;
    case 'thisWeek':
      return fromMs + 7 * DAY_MS;
    case 'thisMonth':
      return mskNextMonthStart(fromMs);
    default:
      return null;
  }
}

/**
 * The range to compare the selected one against.
 *
 * For a closed period that's simply the same length immediately before it.
 * For a period that hasn't finished yet (today at 15:00, this week on
 * Wednesday) comparing against a *whole* previous period would always make
 * today look better - the previous day had its night, today hasn't yet. So
 * the comparison is cut to the same elapsed time: today up to 15:00 is
 * compared with yesterday up to 15:00.
 */
export function previousRangeFor({ fromMs, toMs, presetKey, nowMs = Date.now() }) {
  const span = toMs - fromMs;
  const preset = presetKey ? presetRange(presetKey, nowMs) : null;
  if (preset && preset.partial && preset.fromMs === fromMs) {
    let prevFrom;
    if (presetKey === 'today') prevFrom = fromMs - DAY_MS;
    else if (presetKey === 'thisWeek') prevFrom = fromMs - 7 * DAY_MS;
    else if (presetKey === 'thisMonth') prevFrom = mskMonthStart(fromMs - DAY_MS);
    else prevFrom = fromMs - span; // rolling presets: exact same length

    // Never run past the current period's own start (a 31st-of-the-month
    // "this month" compared against a 30-day previous month would otherwise
    // overshoot into the current month).
    const prevTo = Math.min(prevFrom + span, fromMs);
    return { fromMs: prevFrom, toMs: prevTo };
  }
  return { fromMs: fromMs - span, toMs: fromMs };
}

export const PERIOD_GROUPS = [
  {
    label: 'Быстро',
    options: [
      { key: 'today', label: 'Сегодня' },
      { key: 'yesterday', label: 'Вчера' },
    ],
  },
  {
    label: 'Календарь',
    options: [
      { key: 'thisWeek', label: 'Эта неделя' },
      { key: 'lastWeek', label: 'Прошлая неделя' },
      { key: 'thisMonth', label: 'Этот месяц' },
      { key: 'lastMonth', label: 'Прошлый месяц' },
    ],
  },
  {
    label: 'Скользящие',
    options: [
      { key: '24h', label: 'Последние 24 часа' },
      { key: '7d', label: 'Последние 7 дней' },
      { key: '30d', label: 'Последние 30 дней' },
      { key: '90d', label: 'Последние 90 дней' },
    ],
  },
];

export const PERIOD_LABELS = Object.fromEntries(
  PERIOD_GROUPS.flatMap((g) => g.options).map((o) => [o.key, o.label])
);
