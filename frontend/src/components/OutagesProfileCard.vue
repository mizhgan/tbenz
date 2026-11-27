<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Chart from 'chart.js/auto';
import { formatMinutes } from '../utils/colorScale';

/**
 * Two compact bar charts that answer questions the rest of the reports page
 * can't: *when* stations drop (hour of day) and *how long* a typical outage
 * lasts (distribution, not just the mean).
 *
 * Fed by metricsService.getOutagesProfileUncached, which reads the
 * precomputed StationOutage rows rather than re-deriving streaks from raw
 * snapshots.
 */
const props = defineProps({
  profile: { type: Object, default: null },
  errorMessage: { type: String, default: '' },
});

const hourCanvasRef = ref(null);
const durationCanvasRef = ref(null);
let hourChart = null;
let durationChart = null;

const total = computed(() => props.profile?.total ?? 0);
const peakHour = computed(() => props.profile?.peakHour ?? null);

function pad(n) {
  return String(n).padStart(2, '0');
}

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function destroyCharts() {
  if (hourChart) {
    hourChart.destroy();
    hourChart = null;
  }
  if (durationChart) {
    durationChart.destroy();
    durationChart = null;
  }
}

function render() {
  destroyCharts();
  const profile = props.profile;
  if (!profile || !hourCanvasRef.value || !durationCanvasRef.value) return;

  const dark = isDarkTheme();
  const tickColor = dark ? '#94a3b8' : '#4b5563';
  const gridColor = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(107, 114, 128, 0.12)';
  const baseBar = dark ? 'rgba(96, 165, 250, 0.65)' : 'rgba(37, 99, 235, 0.55)';
  const peakBar = dark ? '#fbbf24' : '#f59e0b';

  const peak = profile.peakHour?.hour ?? -1;
  hourChart = new Chart(hourCanvasRef.value, {
    type: 'bar',
    data: {
      labels: profile.byHour.map((b) => pad(b.hour)),
      datasets: [
        {
          label: 'Отключений',
          data: profile.byHour.map((b) => b.count),
          backgroundColor: profile.byHour.map((b) => (b.hour === peak ? peakBar : baseBar)),
          borderRadius: 3,
          barPercentage: 0.82,
          categoryPercentage: 0.9,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => `${items[0].label}:00`,
            label: (item) => `${item.raw} отключений`,
          },
        },
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: tickColor, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 },
        },
        y: {
          beginAtZero: true,
          grid: { color: gridColor },
          ticks: { color: tickColor, precision: 0 },
        },
      },
    },
  });

  durationChart = new Chart(durationCanvasRef.value, {
    type: 'bar',
    data: {
      labels: profile.durationBuckets.map((b) => b.label),
      datasets: [
        {
          label: 'Отключений',
          data: profile.durationBuckets.map((b) => b.count),
          backgroundColor: baseBar,
          borderRadius: 3,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (item) => {
              const bucket = profile.durationBuckets[item.dataIndex];
              return `${item.raw} (${bucket.sharePct === null ? '—' : `${bucket.sharePct.toFixed(0)}%`})`;
            },
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          grid: { color: gridColor },
          ticks: { color: tickColor, precision: 0 },
        },
        y: {
          grid: { display: false },
          ticks: { color: tickColor },
        },
      },
    },
  });
}

// The canvases only exist once Vue has rendered the `v-else-if="profile"`
// branch - drawing straight from the watcher left two blank default-sized
// canvases on the card (same pitfall as HourlyVsTypicalCard.vue).
async function renderWhenReady() {
  await nextTick();
  render();
}

watch(() => props.profile, renderWhenReady);

let themeObserver = null;

onMounted(() => {
  renderWhenReady();
  themeObserver = new MutationObserver(render);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});

onBeforeUnmount(() => {
  destroyCharts();
  themeObserver?.disconnect();
});
</script>

<template>
  <div class="card section outages-profile">
    <div class="section-header">
      <h2>Отключения <span class="hint small">(АИ-92, АИ-95)</span></h2>
      <span v-if="profile" class="outages-total">{{ total }} за период</span>
    </div>

    <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
    <p v-else-if="profile && !profile.total" class="hint">За выбранный период отключений не было.</p>

    <div v-else-if="profile" class="outages-grid">
      <div class="chart-block">
        <h3>Когда начинаются</h3>
        <p class="chart-note">
          <template v-if="peakHour">
            Чаще всего — в {{ pad(peakHour.hour) }}:00 ({{ peakHour.count }})
          </template>
          <template v-else>Нет данных</template>
        </p>
        <div class="chart-wrap">
          <canvas ref="hourCanvasRef"></canvas>
        </div>
      </div>

      <div class="chart-block">
        <h3>Сколько длятся</h3>
        <p class="chart-note">
          Медиана {{ formatMinutes(profile.medianMinutes) }}
          <template v-if="profile.p90Minutes !== null"> · 90% короче {{ formatMinutes(profile.p90Minutes) }}</template>
          <template v-if="profile.maxMinutes !== null"> · максимум {{ formatMinutes(profile.maxMinutes) }}</template>
        </p>
        <div class="chart-wrap">
          <canvas ref="durationCanvasRef"></canvas>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.outages-profile {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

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

.outages-total {
  font-size: 13px;
  font-weight: 600;
  color: #6b7280;
}

.outages-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
}

.chart-block h3 {
  margin: 0 0 2px;
  font-size: 14px;
  font-weight: 600;
}

.chart-note {
  margin: 0 0 8px;
  font-size: 12px;
  color: #6b7280;
}

.chart-wrap {
  position: relative;
  height: 180px;
}

[data-theme='dark'] .chart-note,
[data-theme='dark'] .outages-total {
  color: #94a3b8;
}

@media (max-width: 860px) {
  .outages-grid {
    grid-template-columns: 1fr;
  }
}
</style>
