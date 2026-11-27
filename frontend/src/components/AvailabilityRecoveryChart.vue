<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Chart from 'chart.js/auto';
import { formatMinutes, bucketPeriodLabel } from '../utils/colorScale';
import { formatMoscow, formatMoscowDate, formatMoscowTime } from '../utils/moscowTime';

// Merges what used to be two separate components (TrendChart.vue,
// RecoveryTrendChart.vue) into one card with two linked Chart.js instances -
// requested live after aligning their x-axes (see metricsService.js's
// enumerateBucketStarts/getSnapshotDataBounds) made it obvious the two
// charts describe the same timeline and should read as one unit, not a
// literal single chart: availability (%) and recovery time (unbounded
// minutes/hours) are different units, so one shared Y axis (or a second one)
// would misrepresent one of them - see this component's own git history for
// the fuller reasoning. What actually delivers "feels like one chart" is
// synced hover: moving the mouse over either canvas drives the *same*
// category index's tooltip on both, via Chart.js's own
// setActiveElements/tooltip.setActiveElements API (no crosshair plugin
// needed - both canvases already share the exact same labels array/order
// thanks to the x-axis alignment fix, so "index i" means the same date in
// both without any date-matching).
const props = defineProps({
  trendBuckets: { type: Array, default: () => [] },
  // Same span, immediately before the selected one - drawn as an optional
  // dashed overlay (see showPrevious below).
  previousTrendBuckets: { type: Array, default: () => [] },
  // Selected period's start, and the previous period's start - used to place
  // the overlay by "position inside the period" (see previousAligned).
  periodFromIso: { type: String, default: '' },
  previousFromIso: { type: String, default: '' },
  // Shown under the trend chart when the period hasn't finished yet, so the
  // final (partial) point isn't read as a real drop.
  incompleteNote: { type: String, default: '' },
  recoveryBuckets: { type: Array, default: () => [] },
  bucketHours: { type: Number, default: 24 },
  direction: { type: String, default: 'unknown' },
  trendErrorMessage: { type: String, default: '' },
  recoveryErrorMessage: { type: String, default: '' },
});

const DIRECTION_META = {
  improving: { label: 'Улучшается', icon: '📈', color: '#16a34a' },
  worsening: { label: 'Ухудшается', icon: '📉', color: '#dc2626' },
  stable: { label: 'Стабильно', icon: '➖', color: '#6b7280' },
  unknown: { label: 'Недостаточно данных', icon: '❔', color: '#6b7280' },
};


const hasRecoveryData = computed(() => props.recoveryBuckets.some((b) => b.outageCount > 0));

// Off by default would hide the feature behind a click nobody makes; on by
// default is the honest "here's how this compares" view, and the checkbox is
// there for anyone who finds it noisy.
const showPrevious = ref(true);
const hasPreviousData = computed(() => props.previousTrendBuckets.some((b) => b.availablePct !== null));

// Both periods are the same length and use the same bucket size, but the
// previous one can be only *partially* covered by data - a 90-day report
// reaches back past this region's first snapshot, so the previous period
// has just its last ~54 days. Index alignment would draw those 54 buckets
// against the *left* edge of the chart (reported live); mapping by time
// instead places each one where it belongs on the previous period's own
// timeline, which ends where the current one begins - i.e. the right-hand
// end of the chart, exactly where those days really sit relative to the
// selected period.
const previousAligned = computed(() => {
  const current = props.trendBuckets;
  const aligned = current.map(() => null);
  const previous = props.previousTrendBuckets;
  if (current.length < 2 || !previous.length) return aligned;
  if (!props.periodFromIso || !props.previousFromIso) return aligned;

  const firstMs = new Date(current[0].bucketStart).getTime();
  const lastMs = new Date(current[current.length - 1].bucketStart).getTime();
  const bucketMs = (lastMs - firstMs) / (current.length - 1);
  if (!bucketMs) return aligned;

  // Each previous bucket goes where its "same point inside the period" would
  // be - e.g. last Tuesday 09:00 sits at this Tuesday 09:00. That's the only
  // mapping that works for every preset: rolling windows, weeks and months
  // (which aren't even the same length as their neighbours - October vs
  // November), and the 90-day case whose previous period is only partially
  // covered by data.
  //
  // Both periods' first buckets are truncated to their own bucket boundary,
  // so the same truncation offset (period start -> first bucket) is applied
  // to the previous start to keep index 0 aligned on both sides.
  const truncationMs = firstMs - new Date(props.periodFromIso).getTime();
  const previousAxisStartMs = new Date(props.previousFromIso).getTime() + truncationMs;
  for (const bucket of previous) {
    if (bucket.availablePct === null || bucket.availablePct === undefined) continue;
    const index = Math.round((new Date(bucket.bucketStart).getTime() - previousAxisStartMs) / bucketMs);
    if (index >= 0 && index < aligned.length) {
      aligned[index] = { pct: bucket.availablePct, bucketStart: bucket.bucketStart };
    }
  }
  return aligned;
});


const trendCanvasRef = ref(null);
const recoveryCanvasRef = ref(null);
let trendChart = null;
let recoveryChart = null;

// Drives `chart`'s own hover/tooltip to the given category index (or clears
// it for index === null) - reused as the target side of both onHover
// callbacks below. Datasets with no value at this index are left out of the
// active set rather than showing an empty tooltip row for them.
// Full date+time for every bucket is unreadable once a 7-day period is
// bucketed hourly: Chart.js rotates dozens of "24.11.2026, 14:00" labels 45
// degrees and they still crowd each other. Compact, period-appropriate
// labels here; the full timestamp stays in the tooltip title (see
// fullTitle below), so nothing is lost - only the axis is de-cluttered.
function buildLabels(historyBuckets) {
  if (!historyBuckets.length) return [];
  const first = new Date(historyBuckets[0].bucketStart).getTime();
  const last = new Date(historyBuckets[historyBuckets.length - 1].bucketStart).getTime();
  const spanMs = last - first;
  const bucketMs = historyBuckets.length > 1 ? spanMs / (historyBuckets.length - 1) : 0;
  const subDaily = bucketMs > 0 && bucketMs < 24 * 3600 * 1000;
  return historyBuckets.map((b) => {
    const d = new Date(b.bucketStart);
    const time = formatMoscowTime(d, { hour: '2-digit', minute: '2-digit' });
    if (spanMs <= 36 * 3600 * 1000) return time;
    const date = formatMoscowDate(d, { day: '2-digit', month: '2-digit' });
    return subDaily ? `${date} ${time}` : date;
  });
}

// Tooltip title always carries the exact bucket timestamp, whatever the axis
// shortened itself to.
function fullTitle(buckets) {
  return (items) => {
    const bucket = buckets[items[0]?.dataIndex];
    return bucket
      ? formatMoscow(bucket.bucketStart, { dateStyle: 'short', timeStyle: 'short' })
      : items[0]?.label ?? '';
  };
}

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function setSyncedIndex(chart, index) {
  if (!chart) return;
  const active =
    index === null
      ? []
      : chart.data.datasets
          .map((_, datasetIndex) => ({ datasetIndex, index }))
          .filter((a) => {
            const v = chart.data.datasets[a.datasetIndex].data[index];
            return v !== null && v !== undefined;
          });
  chart.setActiveElements(active);
  chart.tooltip?.setActiveElements(active, { x: 0, y: 0 });
  chart.update();
}

function renderTrendChart() {
  // Never construct Chart.js on a hidden canvas: Chart.js snapshots the
  // canvas's *own* inline style on construction and restores it verbatim on
  // destroy(). If v-show had set display:none directly on the canvas at
  // that moment, every future destroy()+recreate cycle keeps restoring
  // "none" (Chart.js's own display fallback is `style.display || 'block'`,
  // and the non-empty string 'none' is truthy, so the fallback never
  // kicks in) - the chart gets permanently stuck invisible even after the
  // data (and v-show) say it should be visible again. Skipping
  // construction entirely while there's nothing to show avoids ever
  // creating that poisoned snapshot.
  if (props.trendBuckets.length <= 1) {
    if (trendChart) {
      trendChart.destroy();
      trendChart = null;
    }
    return;
  }

  const labels = buildLabels(props.trendBuckets);

  const datasets = [
    {
      label: 'Доступно',
      data: props.trendBuckets.map((b) => b.availablePct),
      borderColor: '#16a34a',
      backgroundColor: 'rgba(22, 163, 74, 0.35)',
      fill: true,
      stack: 'status',
      tension: 0.2,
      spanGaps: true,
    },
    {
      label: 'Возможно доступно',
      data: props.trendBuckets.map((b) => b.maybeAvailablePct),
      borderColor: '#d97706',
      backgroundColor: 'rgba(217, 119, 6, 0.3)',
      fill: true,
      stack: 'status',
      tension: 0.2,
      spanGaps: true,
    },
    {
      label: 'Недоступно',
      data: props.trendBuckets.map((b) => b.notAvailablePct),
      borderColor: '#dc2626',
      backgroundColor: 'rgba(220, 38, 38, 0.3)',
      fill: true,
      stack: 'status',
      tension: 0.2,
      spanGaps: true,
    },
  ];

  if (showPrevious.value && hasPreviousData.value) {
    datasets.push({
      // Not part of the status stack: its own stack id draws it from zero to
      // its own value, over the stacked bands rather than on top of them.
      // (order < 0 = drawn last, i.e. above the filled areas.)
      label: 'Пред. период (доступно)',
      data: previousAligned.value.map((entry) => entry?.pct ?? null),
      borderColor: '#64748b',
      backgroundColor: 'transparent',
      borderWidth: 2,
      borderDash: [5, 4],
      pointRadius: 0,
      pointHitRadius: 6,
      fill: false,
      tension: 0.2,
      spanGaps: true,
      stack: 'previous',
      order: -1,
    });
  }

  if (trendChart) trendChart.destroy();
  trendChart = new Chart(trendCanvasRef.value, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onHover: (_event, activeElements) => {
        setSyncedIndex(recoveryChart, activeElements.length ? activeElements[0].index : null);
      },
      plugins: {
        tooltip: {
          callbacks: {
            title: fullTitle(props.trendBuckets),
            // The overlay's category shares the current period's x position,
            // so its tooltip row has to name its own date explicitly.
            label: (ctx) => {
              const value = ctx.raw;
              if (value === null || value === undefined) return null;
              if (ctx.dataset.label === 'Пред. период (доступно)') {
                const prevEntry = previousAligned.value[ctx.dataIndex];
                const when = prevEntry
                  ? formatMoscow(prevEntry.bucketStart, { dateStyle: 'short', timeStyle: 'short' })
                  : '';
                return `Пред. период: ${value.toFixed(1)}%${when ? ` (${when})` : ''}`;
              }
              return `${ctx.dataset.label}: ${value.toFixed(1)}%`;
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: isDarkTheme() ? '#94a3b8' : '#4b5563',
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: 12,
          },
        },
        y: {
          stacked: true,
          min: 0,
          max: 100,
          ticks: { callback: (v) => `${v}%`, color: isDarkTheme() ? '#94a3b8' : '#4b5563' },
        },
      },
    },
  });
}

function renderRecoveryChart() {
  // Same reasoning as renderTrendChart's own guard above - the canvas must
  // stay permanently in the DOM either way (v-show in the template below,
  // not v-if/v-else) so canvasRef is never null right when the data flips
  // from empty to non-empty and the watcher fires.
  if (!hasRecoveryData.value) {
    if (recoveryChart) {
      recoveryChart.destroy();
      recoveryChart = null;
    }
    return;
  }

  const labels = buildLabels(props.recoveryBuckets);
  const data = props.recoveryBuckets.map((b) => b.avgRecoveryMinutes);

  if (recoveryChart) recoveryChart.destroy();
  recoveryChart = new Chart(recoveryCanvasRef.value, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Среднее время восстановления',
          data,
          backgroundColor: 'rgba(37, 99, 235, 0.55)',
          borderColor: '#2563eb',
          borderWidth: 1,
          borderRadius: 4,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      onHover: (_event, activeElements) => {
        setSyncedIndex(trendChart, activeElements.length ? activeElements[0].index : null);
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: fullTitle(props.recoveryBuckets),
            label: (ctx) => {
              const bucket = props.recoveryBuckets[ctx.dataIndex];
              if (!bucket) return [];
              return [
                `${formatMinutes(bucket.avgRecoveryMinutes)} в среднем`,
                `${bucket.outageCount} отключений ${bucketPeriodLabel(props.bucketHours)}`,
              ];
            },
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: isDarkTheme() ? '#94a3b8' : '#4b5563',
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: 12,
          },
        },
        y: {
          beginAtZero: true,
          ticks: { callback: (v) => formatMinutes(v), color: isDarkTheme() ? '#94a3b8' : '#4b5563' },
        },
      },
    },
  });
}

// Clears both charts' synced hover state together - covers either canvas's
// own mouseleave, since Chart.js's onHover firing with an empty
// activeElements array (the mouse leaving *that* canvas) already clears the
// other one via setSyncedIndex, but not necessarily itself.
function clearBothHover() {
  setSyncedIndex(trendChart, null);
  setSyncedIndex(recoveryChart, null);
}

let themeObserver = null;

onMounted(() => {
  renderTrendChart();
  renderRecoveryChart();
  themeObserver = new MutationObserver(() => {
    renderTrendChart();
    renderRecoveryChart();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});
watch(() => props.trendBuckets, renderTrendChart, { deep: true });
watch(() => [props.previousTrendBuckets, showPrevious.value], renderTrendChart, { deep: true });
watch(() => [props.recoveryBuckets, props.bucketHours], renderRecoveryChart, { deep: true });
onBeforeUnmount(() => {
  themeObserver?.disconnect();
  if (trendChart) trendChart.destroy();
  if (recoveryChart) recoveryChart.destroy();
});
</script>

<template>
  <div class="card section combo-chart">
    <div class="section-header">
      <h2>Динамика доступности <span class="hint small">(АИ-92, АИ-95)</span></h2>
      <div class="header-right">
        <label v-if="hasPreviousData" class="compare-toggle">
          <input v-model="showPrevious" type="checkbox" />
          Пред. период
        </label>
        <span class="direction-badge" :style="{ color: DIRECTION_META[direction].color }">
          {{ DIRECTION_META[direction].icon }} {{ DIRECTION_META[direction].label }}
        </span>
      </div>
    </div>
    <p v-if="trendErrorMessage" class="error-text">{{ trendErrorMessage }}</p>
    <div class="chart-box" @mouseleave="clearBothHover">
      <p v-if="!trendBuckets.length" class="hint">Нет данных за выбранный период.</p>
      <p v-else-if="trendBuckets.length === 1" class="hint">
        За этот период есть только один опрос — слишком мало для графика. Выберите период подольше.
      </p>
      <div v-show="trendBuckets.length > 1" class="canvas-wrap">
        <canvas ref="trendCanvasRef"></canvas>
      </div>
    </div>
    <p v-if="incompleteNote && trendBuckets.length > 1" class="hint small incomplete-note">
      {{ incompleteNote }}
    </p>

    <div class="combo-divider"></div>

    <h3>Время восстановления после отключений <span class="hint small">(АИ-92, АИ-95)</span></h3>
    <p v-if="recoveryErrorMessage" class="error-text">{{ recoveryErrorMessage }}</p>
    <div class="chart-box chart-box--short" @mouseleave="clearBothHover">
      <p v-if="!hasRecoveryData" class="hint">
        За этот период не было отключений с восстановлением — графику не по чему строиться.
      </p>
      <div v-show="hasRecoveryData" class="canvas-wrap">
        <canvas ref="recoveryCanvasRef"></canvas>
      </div>
    </div>
    <p class="hint small">
      Среднее время от «пропало» до «появилось» по всем станциям района {{ bucketPeriodLabel(bucketHours) }} —
      растущий график значит, что топливо не только реже есть, но и дольше не появляется.
    </p>
  </div>
</template>

<style scoped>
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.section-header h2 {
  margin: 0;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.compare-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: #4b5563;
  cursor: pointer;
  user-select: none;
}

.compare-toggle input {
  margin: 0;
  cursor: pointer;
}

[data-theme='dark'] .compare-toggle {
  color: #cbd5e1;
}

.direction-badge {
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}

.combo-chart h3 {
  font-size: 15px;
  margin: 0 0 4px;
}

.incomplete-note {
  margin: 6px 0 0;
  font-style: italic;
}

.combo-divider {
  border-top: 1px solid #e5e7eb;
  margin: 20px 0 16px;
}

[data-theme='dark'] .incomplete-note {
  margin: 6px 0 0;
  font-style: italic;
}

.combo-divider {
  border-top-color: #334155;
}

.chart-box {
  position: relative;
  height: 280px;
}

.chart-box--short {
  height: 240px;
}

.canvas-wrap {
  position: relative;
  height: 100%;
}
</style>
