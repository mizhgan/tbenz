import { computed, ref } from 'vue';
import { presetRange, previousRangeFor, periodEndFor, PERIOD_LABELS } from '../utils/reportPeriods';
import { formatMoscow, toMoscowInputValue, fromMoscowInputValue } from '../utils/moscowTime';



// Hourly threshold raised from 48h to 7 days (the 7-day preset's own span) -
// 168 hourly points is still nothing for Chart.js to auto-thin (same as the
// daily threshold below, already tuned for a far bigger 90 daily points).
// Daily threshold raised from 14 to 90 days - at 14, a 30-day report fell
// into weekly buckets and rendered as ~5 points. Both thresholds are chosen
// so the fixed presets don't land right on top of one.
function pickBucketHours(spanMs) {
  const spanHours = spanMs / 3600000;
  if (spanHours <= 24 * 7) return 1;
  if (spanHours <= 24 * 90) return 24;
  return 24 * 7;
}

const DEFAULT_PRESET = '7d';

// Calendar presets whose comparison is cut to the same elapsed time (see
// previousRangeFor) - for those, the chart overlay still wants the whole
// previous period.
const PARTIAL_CALENDAR_KEYS = ['today', 'thisWeek', 'thisMonth'];

function fullPreviousRange(presetKey, cutoffPrevious, periodFromMs) {
  if (!presetKey || !PARTIAL_CALENDAR_KEYS.includes(presetKey)) return cutoffPrevious;
  // The previous calendar period ends exactly where this one starts.
  return { fromMs: cutoffPrevious.fromMs, toMs: periodFromMs };
}

/**
 * The selected date range (from/to, plus what to compare it against for the
 * KPI deltas and the chart overlay) and the bucket size derived from it.
 *
 * Presets come in two flavours now (see utils/reportPeriods.js): calendar
 * ones that match how people talk about a report ("вчера", "прошлая
 * неделя") and the original rolling ones ("последние 7 дней"). The
 * comparison range is not just "the same length before": for a period that
 * hasn't finished yet it is cut to the same elapsed time, so "сегодня до
 * 15:00" is compared with "вчера до 15:00" instead of a full yesterday.
 *
 * `presetKey` is null for a manually edited custom range.
 */
export function useReportPeriod({ onChange, initialPresetKey = null, initialFromMs = null, initialToMs = null }) {
  const initialPreset = initialPresetKey && PERIOD_LABELS[initialPresetKey] ? initialPresetKey : null;
  // An exact custom range restored from the URL, used only when the link
  // didn't carry a preset key.
  const hasInitialRange =
    Number.isFinite(initialFromMs) && Number.isFinite(initialToMs) && initialToMs > initialFromMs;

  const start = initialPreset
    ? { ...presetRange(initialPreset), key: initialPreset }
    : hasInitialRange
      ? { fromMs: initialFromMs, toMs: initialToMs, partial: false, key: null }
      : { ...presetRange(DEFAULT_PRESET), key: DEFAULT_PRESET };

  const fromMs = ref(start.fromMs);
  const toMs = ref(start.toMs);
  const presetKey = ref(start.key);
  const partial = ref(start.partial);

  const initialPrevious = previousRangeFor({
    fromMs: start.fromMs,
    toMs: start.toMs,
    presetKey: start.key,
  });
  const prevFromMs = ref(initialPrevious.fromMs);
  const prevToMs = ref(initialPrevious.toMs);
  // The previous period *in full* - the same as prevFrom/prevTo for closed
  // and rolling periods, but for an unfinished calendar one it runs to the
  // period's own end rather than stopping at the same elapsed time. The chart
  // overlay uses this, so yesterday's evening (etc.) stays visible next to
  // today's data; the KPI deltas keep using the cut range below.
  const initialFull = fullPreviousRange(start.key, initialPrevious, start.fromMs);
  const prevFullFromMs = ref(initialFull.fromMs);
  const prevFullToMs = ref(initialFull.toMs);

  // Exposed as their own computed properties (not just local vars inside
  // loadMetrics) so the template can pass the page's actual selected period
  // down to StationHighlightCards' ribbons too - those used to always show a
  // fixed last-7-days regardless of what period was picked here.
  const fromIso = computed(() => new Date(fromMs.value).toISOString());
  const toIso = computed(() => new Date(toMs.value).toISOString());
  const prevFromIso = computed(() => new Date(prevFromMs.value).toISOString());
  const prevToIso = computed(() => new Date(prevToMs.value).toISOString());
  const prevFullFromIso = computed(() => new Date(prevFullFromMs.value).toISOString());
  const prevFullToIso = computed(() => new Date(prevFullToMs.value).toISOString());
  // Single source of truth for the period's chosen bucket size - loadMetrics
  // uses it for every bucketed API call, AvailabilityRecoveryChart.vue's own
  // recovery-trend tooltip and hint text use it to phrase "за день"/"за
  // неделю" instead of guessing independently.
  const bucketHours = computed(() => pickBucketHours(toMs.value - fromMs.value));

  const presetLabel = computed(() => (presetKey.value ? PERIOD_LABELS[presetKey.value] : 'Свой период'));

  // The end of the *period* as opposed to the end of the data: for an
  // unfinished calendar preset ("Сегодня" at 15:00) the charts still draw the
  // whole day, leaving the remaining hours empty. null means "no padding" -
  // rolling windows and custom ranges already end at their own last moment.
  const axisToMs = computed(() => (presetKey.value ? periodEndFor(presetKey.value, fromMs.value) : null));
  const axisToIso = computed(() => (axisToMs.value ? new Date(axisToMs.value).toISOString() : null));
  // Only calendar presets get the "period isn't over yet" note - a rolling
  // window's half-buckets at both ends are inherent to it, not news.
  const incompleteNote = computed(() => {
    if (!partial.value || !presetKey.value) return '';
    if (!['today', 'thisWeek', 'thisMonth'].includes(presetKey.value)) return '';
    // Also explains why the comparison line stops early: it is cut to the
    // same elapsed stretch, not the whole previous period.
    return 'Период ещё не закончился: последняя точка неполная. Показатели сравниваются с тем же отрезком прошлого периода, а пунктир на графике — прошлый период целиком.';
  });

  function applyRange(from, to, key) {
    const preset = key ? presetRange(key) : null;
    fromMs.value = from;
    toMs.value = to;
    presetKey.value = key;
    partial.value = preset ? preset.partial : false;
    const previous = previousRangeFor({ fromMs: from, toMs: to, presetKey: key });
    prevFromMs.value = previous.fromMs;
    prevToMs.value = previous.toMs;
    const full = fullPreviousRange(key, previous, from);
    prevFullFromMs.value = full.fromMs;
    prevFullToMs.value = full.toMs;
    onChange();
  }

  // A native <input type="datetime-local"> renders its own displayed text in
  // whatever format the visitor's OS locale gives Chromium - confirmed live,
  // that's US-style "MM/DD/YYYY, hh:mm AM/PM" even with the page (and even an
  // explicit Playwright browser-context locale) set to ru-RU, since it's tied
  // to the OS itself, something this app has no way to override. On a
  // Russian-language page that reads as ambiguous at best - this plain-text
  // echo underneath is always formatted the same way regardless of the
  // visitor's own OS, so there's at least one unambiguous confirmation of
  // what's actually selected.
  function formatRuDateTime(ms) {
    return formatMoscow(ms, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  const fromInput = computed({
    // Moscow wall time in the picker itself, not the visitor's own timezone -
    // otherwise the controls would disagree with every chart on the page.
    get: () => toMoscowInputValue(fromMs.value),
    set: (v) => {
      const parsed = fromMoscowInputValue(v);
      if (Number.isFinite(parsed) && parsed < toMs.value) {
        applyRange(parsed, toMs.value, null); // manual edit = custom range
      }
    },
  });
  const toInput = computed({
    get: () => toMoscowInputValue(toMs.value),
    set: (v) => {
      const parsed = fromMoscowInputValue(v);
      if (Number.isFinite(parsed) && parsed > fromMs.value) {
        applyRange(fromMs.value, parsed, null);
      }
    },
  });

  function setPreset(key) {
    const range = presetRange(key);
    if (!range) return;
    applyRange(range.fromMs, range.toMs, key);
  }

  return {
    fromMs,
    toMs,
    fromIso,
    toIso,
    prevFromIso,
    prevToIso,
    prevFullFromIso,
    prevFullToIso,
    bucketHours,
    fromInput,
    toInput,
    presetKey,
    presetLabel,
    axisToIso,
    incompleteNote,
    setPreset,
    formatRuDateTime,
  };
}
