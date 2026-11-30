<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Chart from 'chart.js/auto';
import { metricsApi } from '../api/metrics';
import { formatPct } from '../utils/colorScale';

/**
 * "Сейчас по сравнению с обычным" - today's availability hour by hour against
 * what this region normally looks like at the same hour (last 7 days, plus a
 * same-weekday baseline over the last 4 weeks - see metricsService.js's
 * getHourlyVsTypicalUncached for how those two windows differ and why).
 *
 * Deliberately independent of the reports page's own period selector: that
 * one answers "how was the selected stretch", this one answers "is right now
 * abnormal", which a period aggregate can't say at all.
 */
const props = defineProps({
  regionId: { type: String, default: '' },
  // Incremented by the page on every refresh/period change - this card has
  // its own request (it isn't scoped to the selected period), so it can't
  // ride along with the shared metric batch and would otherwise stay frozen
  // until a full page reload.
  refreshKey: { type: Number, default: 0 },
});

const FUEL_OPTIONS = [
  { key: 'all', label: 'АИ-92 + АИ-95' },
  { key: '92', label: 'АИ-92' },
  { key: '95', label: 'АИ-95' },
];

const fuelType = ref('all');
const data = ref(null);
const loading = ref(false);
const errorMessage = ref('');

const canvasRef = ref(null);
let chart = null;
let requestToken = 0;

const fuelLabel = computed(() => FUEL_OPTIONS.find((o) => o.key === fuelType.value)?.label ?? '');

const current = computed(() => data.value?.now ?? null);
const typical = computed(() => data.value?.typical ?? null);
const weekday = computed(() => data.value?.weekday ?? null);

// Dative plural for the legend ("по пятницам", not "по пятницам" built by
// suffix - the consonant-ending weekdays would come out as
// "по понедельникм"). Indexed by the nominative the backend sends.
const WEEKDAY_PLURALS = {
  понедельник: 'понедельникам',
  вторник: 'вторникам',
  среда: 'средам',
  четверг: 'четвергам',
  пятница: 'пятницам',
  суббота: 'субботам',
  воскресенье: 'воскресеньям',
};

function weekdayPlural(name) {
  return WEEKDAY_PLURALS[name] || `${name}м`;
}

// "4 нед." spells out the window: the corridor and the dashed average come
// from the last 7 days, while this line averages the last four occurrences
// of the same weekday - so it can legitimately sit outside the corridor
// (three of those four Fridays are older than the band's own window).
const weekdayLegendLabel = computed(() => {
  const w = weekday.value;
  return w && w.days >= 2 ? `По ${weekdayPlural(w.name)} (${w.days} нед.)` : '';
});

const delta = computed(() => typical.value?.delta ?? null);
const deltaClass = computed(() => {
  if (delta.value === null) return '';
  return delta.value >= 0 ? 'good' : 'bad';
});

function formatDelta(value) {
  if (value === null || value === undefined) return '—';
  const sign = value >= 0 ? '↑' : '↓';
  return `${sign} ${Math.abs(value).toFixed(1)} п.п.`;
}

function hoursLabel(hour) {
  return `${String(hour).padStart(2, '0')}:00`;
}

function destroyChart() {
  if (chart) {
    chart.destroy();
    chart = null;
  }
}

// Vertical "сейчас" marker - a plain Chart.js plugin instead of the
// annotation plugin (one line of dashed ink doesn't justify another
// dependency).
const nowMarkerPlugin = {
  id: 'nowMarker',
  afterDatasetsDraw(instance, _args, opts) {
    const index = opts?.index;
    if (index === null || index === undefined) return;
    const x = instance.scales.x?.getPixelForValue(index);
    const { top, bottom } = instance.chartArea || {};
    if (x === null || x === undefined || top === undefined) return;
    const ctx = instance.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(37, 99, 235, 0.45)';
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.restore();
  },
};

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function renderChart() {
  destroyChart();
  const payload = data.value;
  if (!canvasRef.value || !payload) return;

  const { series } = payload;
  const dark = isDarkTheme();
  const tickColor = dark ? '#94a3b8' : '#4b5563';
  const gridColor = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(107, 114, 128, 0.12)';
  const typicalColor = dark ? '#94a3b8' : '#6b7280';
  const bandColor = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(107, 114, 128, 0.14)';
  const todayColor = dark ? '#60a5fa' : '#2563eb';
  const weekdayColor = dark ? '#c4b5fd' : '#8b5cf6';
  const hasWeekday = payload.weekday.days >= 2 && series.weekday.some((v) => v != null);
  const weekdayLabel = weekdayLegendLabel.value;
  const pointBorder = dark ? '#0f172a' : '#ffffff';
  const labels = series.hours.map(hoursLabel);
  const nowIndex = payload.now ? series.hours.indexOf(payload.now.hour) : -1;
  const radiusArray = series.today.map((_, i) => (i === nowIndex ? 5 : 2.5));

  chart = new Chart(canvasRef.value, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          id: 'max',
          label: 'Максимум за 7 дней',
          data: series.max,
          borderWidth: 0,
          pointRadius: 0,
          pointHitRadius: 0,
          fill: false,
          tension: 0.3,
          backgroundColor: 'transparent',
        },
        {
          id: 'min',
          label: 'Минимум за 7 дней',
          data: series.min,
          borderWidth: 0,
          pointRadius: 0,
          pointHitRadius: 0,
          fill: '-1',
          tension: 0.3,
          backgroundColor: bandColor,
        },
        {
          id: 'typical',
          label: 'Обычно',
          data: series.typical,
          borderColor: typicalColor,
          borderWidth: 2,
          borderDash: [6, 4],
          pointRadius: 0,
          pointHitRadius: 0,
          fill: false,
          tension: 0.3,
        },
        // Only when there are at least two prior same-weekday days to
        // average - the on-page text already says "по пятницам обычно 79%",
        // so the curve behind that number belongs on the chart too (one
        // weekday's own sample over a 7-day window is just that day, which
        // the 7-day average already covers).
        ...(hasWeekday
          ? [
              {
                id: 'weekday',
                label: weekdayLabel,
                data: series.weekday,
                borderColor: weekdayColor,
                borderWidth: 2,
                borderDash: [2, 3],
                pointRadius: 0,
                pointHitRadius: 0,
                fill: false,
                tension: 0.3,
              },
            ]
          : []),
        {
          id: 'today',
          label: 'Сегодня',
          data: series.today,
          borderColor: todayColor,
          backgroundColor: todayColor,
          borderWidth: 3,
          pointRadius: radiusArray,
          pointBorderWidth: 2,
          pointBorderColor: pointBorder,
          pointHoverRadius: 5,
          fill: false,
          tension: 0.3,
          spanGaps: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        nowMarker: { index: nowIndex >= 0 ? nowIndex : null },
        tooltip: {
          callbacks: {
            title: (items) => (items.length ? items[0].label : ''),
            label: (item) => {
              if (item.raw === null) return null;
              if (item.dataset.id === 'today') return `Сегодня: ${formatPct(item.raw, 1)}`;
              if (item.dataset.id === 'typical') return `Обычно: ${formatPct(item.raw, 1)}`;
              if (item.dataset.id === 'weekday') return `${weekdayLabel}: ${formatPct(item.raw, 1)}`;
              return null;
            },
            afterBody: (items) => {
              if (!items.length) return [];
              const hour = series.hours[items[0].dataIndex];
              const lines = [];
              const min = series.min[hour];
              const max = series.max[hour];
              if (min !== null && max !== null) lines.push(`Разброс 7 дней: ${formatPct(min, 0)}–${formatPct(max, 0)}`);
              return lines;
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12, color: tickColor },
        },
        y: {
          min: 0,
          max: 100,
          ticks: { callback: (value) => `${value}%`, color: tickColor },
          grid: { color: gridColor },
        },
      },
    },
    plugins: [nowMarkerPlugin],
  });
}

// "regionId:refreshKey" of the last request - on first paint the mount load
// and the page's own first refresh tick both fire, which used to mean two
// identical requests.
let lastLoadKey = null;

async function load({ force = false } = {}) {
  if (!props.regionId) return;
  const loadKey = `${props.regionId}:${props.refreshKey}:${fuelType.value}`;
  if (!force && loadKey === lastLoadKey) return;
  lastLoadKey = loadKey;
  const token = ++requestToken;
  loading.value = true;
  errorMessage.value = '';
  try {
    const result = await metricsApi.hourlyVsTypical(props.regionId, { fuelType: fuelType.value });
    if (token !== requestToken) return;
    data.value = result;
    // The canvas only exists once Vue has actually rendered the
    // `v-else-if="data && current"` branch - assigning data.value alone
    // leaves canvasRef null, and a chart created from null silently never
    // appears (the card rendered, with a blank 300x150 default canvas).
    await nextTick();
    renderChart();
  } catch (err) {
    if (token !== requestToken) return;
    data.value = null;
    destroyChart();
    errorMessage.value = err.response?.data?.error || 'Не удалось загрузить сравнение';
  } finally {
    if (token === requestToken) loading.value = false;
  }
}

function setFuel(key) {
  if (fuelType.value === key) return;
  fuelType.value = key;
  load({ force: true });
}

// One load per tick even when both a region change and the page's refresh
// fire together (changing region does both).
let pendingLoad = null;
function scheduleLoad() {
  if (pendingLoad) return;
  pendingLoad = Promise.resolve().then(() => {
    pendingLoad = null;
    load();
  });
}
watch(() => [props.regionId, props.refreshKey], scheduleLoad);

// Chart.js paints onto a canvas, so it can't inherit either the card's CSS or
// its themes - a theme flip has to redraw with the other palette.
let themeObserver = null;

onMounted(() => {
  // The page's own mount refresh bumps refreshKey immediately after this
  // component mounts, so a direct load() here would always be a second,
  // identical request. Wait one macrotask: by then the watcher above has
  // already started a load, and this only fires as a fallback if nothing
  // did (e.g. the parent never triggered a refresh).
  setTimeout(() => {
    if (!lastLoadKey) scheduleLoad();
  }, 0);
  themeObserver = new MutationObserver(() => {
    if (data.value) renderChart();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});

onBeforeUnmount(() => {
  destroyChart();
  themeObserver?.disconnect();
});
</script>

<template>
  <div class="card section hourly-vs-typical">
    <div class="section-header">
      <h2>Сейчас по сравнению с обычным <span class="hint small">({{ fuelLabel }})</span></h2>
      <div class="fuel-toggle">
        <button
          v-for="option in FUEL_OPTIONS"
          :key="option.key"
          type="button"
          class="btn secondary"
          :class="{ active: fuelType === option.key }"
          @click="setFuel(option.key)"
        >
          {{ option.label }}
        </button>
      </div>
    </div>

    <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
    <div v-else-if="loading && !data" class="hourly-loading">Загрузка...</div>

    <template v-else-if="data && current">
      <div class="headline">
        <div class="headline-main">
          <div class="headline-value">{{ formatPct(current.pct, 1) }}</div>
          <div class="headline-caption">
            сейчас, {{ hoursLabel(current.hour) }}
            <span v-if="!current.isToday" class="stale-note">(последние данные: {{ current.date }})</span>
          </div>
        </div>
        <div class="headline-side">
          <div v-if="delta !== null" class="headline-delta" :class="deltaClass">
            {{ formatDelta(delta) }} <span class="delta-note">к обычному для этого часа</span>
          </div>
          <div class="headline-sub">
            <template v-if="typical.availablePct !== null">
              Обычно {{ formatPct(typical.availablePct, 0) }}
              <template v-if="typical.minPct !== null && typical.maxPct !== null">
                (за 7 дней {{ formatPct(typical.minPct, 0) }}–{{ formatPct(typical.maxPct, 0) }})
              </template>
            </template>
            <template v-if="weekday.availablePct !== null && weekday.days >= 2">
              · по {{ weekdayPlural(weekday.name) }} обычно {{ formatPct(weekday.availablePct, 0) }}
            </template>
          </div>
        </div>
      </div>

      <div class="chart-wrap">
        <canvas ref="canvasRef"></canvas>
      </div>

      <div class="chart-legend">
        <span class="legend-item"><i class="swatch today"></i>Сегодня</span>
        <span class="legend-item"><i class="swatch typical"></i>Обычно (7 дней)</span>
        <span
          v-if="weekdayLegendLabel"
          class="legend-item"
          title="Среднее по прошлым дням того же дня недели — окно шире, чем у коридора (7 дней), поэтому линия может выходить за него"
        >
          <i class="swatch weekday"></i>{{ weekdayLegendLabel }}
        </span>
        <span class="legend-item"><i class="swatch band"></i>Разброс прошлых дней</span>
      </div>
    </template>

    <p v-else-if="data" class="hint">Недостаточно данных для сравнения.</p>
  </div>
</template>

<style scoped>
.hourly-vs-typical {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* .section-header's layout lives in ReportsView.vue's own scoped styles, so
   it doesn't reach this component's elements - redeclared here. */
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.section-header h2 {
  margin: 0;
}

.fuel-toggle {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-left: auto;
}

.fuel-toggle .btn.active {
  background: #dbeafe;
  color: #1d4ed8;
}

[data-theme='dark'] .fuel-toggle .btn.active {
  background: #1e3a8a;
  color: #bfdbfe;
}

.headline {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.headline-value {
  font-size: 34px;
  font-weight: 700;
  line-height: 1.1;
}

.headline-caption {
  font-size: 12px;
  color: #6b7280;
  margin-top: 2px;
}

.stale-note {
  color: #b45309;
}

.headline-side {
  text-align: right;
}

.headline-delta {
  font-size: 14px;
  font-weight: 700;
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
}

.headline-delta.good {
  color: #15803d;
  background: rgba(22, 163, 74, 0.12);
}

.headline-delta.bad {
  color: #b91c1c;
  background: rgba(220, 38, 38, 0.1);
}

.delta-note {
  font-weight: 400;
  color: #6b7280;
}

.headline-sub {
  font-size: 12px;
  color: #6b7280;
  margin-top: 4px;
}

.chart-wrap {
  position: relative;
  height: 240px;
}

.chart-legend {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 12px;
  color: #6b7280;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.swatch {
  width: 14px;
  height: 3px;
  border-radius: 2px;
  display: inline-block;
}

.swatch.today {
  background: #2563eb;
  height: 3px;
}

.swatch.typical {
  background: #9ca3af;
  height: 2px;
}

.swatch.weekday {
  background: #8b5cf6;
  height: 2px;
}

[data-theme='dark'] .swatch.weekday {
  background: #c4b5fd;
}

.swatch.band {
  background: rgba(107, 114, 128, 0.25);
  height: 10px;
  border-radius: 3px;
  width: 14px;
}

.hourly-loading {
  color: #6b7280;
  font-size: 13px;
}

[data-theme='dark'] .headline-caption,
[data-theme='dark'] .headline-sub,
[data-theme='dark'] .chart-legend,
[data-theme='dark'] .hourly-loading {
  color: #94a3b8;
}

[data-theme='dark'] .headline-delta.good {
  color: #4ade80;
  background: rgba(74, 222, 128, 0.14);
}

[data-theme='dark'] .headline-delta.bad {
  color: #f87171;
  background: rgba(248, 113, 113, 0.14);
}

@media (max-width: 640px) {
  .headline-side {
    text-align: left;
  }
}
</style>
