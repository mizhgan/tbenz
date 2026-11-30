<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { formatMinutes, formatPct } from '../utils/colorScale';
import AvailabilityRecoveryChart from '../components/AvailabilityRecoveryChart.vue';
import AvailabilityHeatmap from '../components/AvailabilityHeatmap.vue';
import StationHighlightCards from '../components/StationHighlightCards.vue';
import StationsTable from '../components/StationsTable.vue';
import StationDetailModal from '../components/StationDetailModal.vue';
import HourlyVsTypicalCard from '../components/HourlyVsTypicalCard.vue';
import OutagesProfileCard from '../components/OutagesProfileCard.vue';
import { useReportPeriod } from '../composables/useReportPeriod';
import { useReportMetrics } from '../composables/useReportMetrics';
import { useReportSummary } from '../composables/useReportSummary';
import { useStationDetail } from '../composables/useStationDetail';
import { useReportCard } from '../composables/useReportCard';
import { PERIOD_GROUPS } from '../utils/reportPeriods';

const route = useRoute();
const router = useRouter();

// Period in the URL, so a reloaded or forwarded link opens the same report
// instead of silently resetting to the last 7 days.
function parseQueryTime(value) {
  if (typeof value !== 'string') return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}
const initialFromMs = parseQueryTime(route.query.from);
const initialToMs = parseQueryTime(route.query.to);
// A preset link ("Сегодня", "Последние 7 дней") is meant to stay relative,
// so it stores its key and is re-resolved on every open; a custom range
// stores exact timestamps and stays pinned.
const initialPresetKey = typeof route.query.period === 'string' ? route.query.period : null;

// The selected date range/preset/bucket size - see useReportPeriod.js.
// onChange (a preset click or a manual datetime-local edit) re-fetches for
// the new range via useReportMetrics' loadMetrics below - referenced here
// before it's declared, which is fine since onChange is only ever called
// later (on user interaction), by which point loadMetrics already exists.
const {
  fromMs,
  toMs,
  fromIso,
  toIso,
  prevFromIso,
  prevToIso,
  prevFullFromIso,
  prevFullToIso,
  bucketHours,
  axisToIso,
  fromInput,
  toInput,
  presetKey,
  incompleteNote,
  setPreset,
  formatRuDateTime,
} = useReportPeriod({
  onChange: () => loadMetrics(),
  initialPresetKey,
  initialFromMs,
  initialToMs,
});

function onPresetSelect(event) {
  if (event.target.value) setPreset(event.target.value);
}

// Region list/selection and the actual metrics fetch for the period above -
// see useReportMetrics.js. onBeforeLoad similarly forward-references
// reportCard.resetReportCard, constructed further below.
const {
  regions,
  selectedRegionId,
  selectedRegion,
  loading,
  errorMessage,
  trendBuckets,
  previousTrendBuckets,
  forecastDirection,
  stations,
  previousStations,
  heatmapCells,
  recoveryTrendBuckets,
  refreshTick,
  outagesProfile,
  previousOutagesProfile,
  dataHealth,
  sectionErrors,
  loadRegions,
  loadMetrics,
} = useReportMetrics({
  fromIso,
  toIso,
  axisToIso,
  prevFromIso,
  prevToIso,
  prevFullFromIso,
  prevFullToIso,
  bucketHours,
  initialRegionId: route.query.region || '',
  onBeforeLoad: () => resetReportCard(),
});

// The KPI cards' weighted-average summary (this period + previous, for the
// delta lines) - see useReportSummary.js.
const {
  summary,
  availabilityDelta,
  outagesDelta,
  recoveryDelta,
  formatSignedPct,
  formatSignedMinutes,
  formatSignedCount,
  formatArrow,
} = useReportSummary({ stations, previousStations, outagesProfile, previousOutagesProfile });

// Show the loading veil only if a request is actually slow - a 150 ms flash
// on an already-cached period reads as a glitch, not as feedback.
const showLoadingVeil = ref(false);
let loadingVeilTimer = null;
watch(loading, (value) => {
  clearTimeout(loadingVeilTimer);
  if (value) {
    loadingVeilTimer = setTimeout(() => {
      showLoadingVeil.value = true;
    }, 150);
  } else {
    showLoadingVeil.value = false;
  }
});

// Data-health strip: "how fresh and how complete is what we're showing".
const dataHealthAge = computed(() => {
  const minutes = dataHealth.value?.ageMinutes;
  if (minutes === null || minutes === undefined) return null;
  if (minutes < 60) return `${Math.max(0, Math.round(minutes))} мин`;
  const hours = minutes / 60;
  return hours < 48 ? `${hours.toFixed(1)} ч` : `${(hours / 24).toFixed(1)} дн`;
});
const stationsCovered = computed(() => {
  const health = dataHealth.value;
  if (!health) return null;
  return Math.max(0, health.stationsInPeriod - health.stationsWithoutData);
});

const stationsSort = ref('best');
// Reported live: the full ~100-row stations table used to always render
// inline, pushing the share-card section (and anyone who just wants to
// generate/copy the report image) several screens down. Collapsed by
// default - the top-5 highlight cards right above already cover "what's
// good/bad at a glance"; this table's own job (see StationsTable.vue's
// own doc comment) is a deliberate look-up, not something everyone needs
// to scroll past every time. v-if (not v-show) below so the ~100-row
// sort/search table isn't even built until someone actually opens it.
const stationsTableOpen = ref(false);

// Sorted/selected by rankScore (shrunk toward the region's own rate, so a
// station with barely any evidence this period can't win "лучшая"/"худшая"
// purely on a lucky or unlucky small sample), but every printed
// availablePct stays the plain, unshrunk rate - see metricsService.js's
// getStationMetricsUncached for the full rationale (reported live: a
// station with zero interruptions the whole period was printing less than
// 100%, which reads as a bug, not a nuance, since a reader has no way to
// know the number they're looking at was silently adjusted).
const highlightedStations = computed(() => {
  const dir = stationsSort.value === 'best' ? -1 : 1;
  return [...stations.value]
    .filter((s) => s.rankScore !== null)
    .sort((a, b) => dir * (a.rankScore - b.rankScore))
    .slice(0, 5);
});

// Shareable report card - client-side canvas, same approach and UI pattern
// (generate -> preview -> copy/download/share) as the station card in
// StationDetailModal.vue. See useReportCard.js.
const {
  cardUrl,
  copyFeedback,
  cardGenerating,
  cardError,
  clipboardSupported,
  canShareCard,
  resetReportCard,
  generateReportCard,
  copyReportCardToClipboard,
  shareReportCard,
} = useReportCard({
  selectedRegion,
  fromMs,
  toMs,
  fromIso,
  toIso,
  summary,
  trendBuckets,
  recoveryTrendBuckets,
  forecastDirection,
  highlightedStations,
  stationsSort,
});

// Station detail modal, opened from a station name in either table below -
// see useStationDetail.js.
const { detailStation, showDetailModal, detailLoadingId, detailError, openStationDetail, closeDetailModal } =
  useStationDetail();

// Keep the address bar in step with the selected region/period. Only ever
// user-driven state changes reach here (presets, date edits, region select),
// never the periodic metric refresh, so this doesn't thrash history.
watch([selectedRegionId, fromIso, toIso, presetKey], () => {
  if (!selectedRegionId.value) return;
  const round = (iso) => new Date(Math.floor(new Date(iso).getTime() / 1000) * 1000).toISOString();
  const query = { ...route.query, region: selectedRegionId.value, from: round(fromIso.value), to: round(toIso.value) };
  if (presetKey.value) query.period = presetKey.value;
  else delete query.period;
  router.replace({ query });
});

onMounted(async () => {
  await loadRegions();
  if (selectedRegionId.value) await loadMetrics();
});
</script>

<template>
  <div class="reports-page">
    <div class="page-header">
      <h1>Отчёты</h1>
    </div>

    <div class="controls card">
      <div class="form-row region-select">
        <label>Район</label>
        <select v-if="regions.length" v-model="selectedRegionId" @change="loadMetrics">
          <option v-for="r in regions" :key="r._id" :value="r._id">{{ r.name }}</option>
        </select>
        <div v-else class="skeleton skeleton-select" aria-hidden="true"></div>
      </div>


      <div class="quick-presets">
        <button
          class="btn secondary"
          :class="{ active: presetKey === 'today' }"
          :disabled="!regions.length"
          @click="setPreset('today')"
        >
          Сегодня
        </button>
        <button
          class="btn secondary"
          :class="{ active: presetKey === 'yesterday' }"
          :disabled="!regions.length"
          @click="setPreset('yesterday')"
        >
          Вчера
        </button>
      </div>

      <div class="form-row period-select">
        <label>Период</label>
        <select :disabled="!regions.length" :value="presetKey || ''" @change="onPresetSelect">
          <option value="" disabled>Свой период</option>
          <optgroup v-for="group in PERIOD_GROUPS" :key="group.label" :label="group.label">
            <option v-for="option in group.options" :key="option.key" :value="option.key">
              {{ option.label }}
            </option>
          </optgroup>
        </select>
      </div>

      <button class="btn" :disabled="loading" @click="loadMetrics">
        {{ loading ? 'Загрузка...' : 'Обновить' }}
      </button>

      <div class="date-range">
        <div class="form-row">
          <label>С</label>
          <input type="datetime-local" v-model.lazy="fromInput" :disabled="!regions.length" />
          <span class="date-echo">{{ formatRuDateTime(fromMs) }}</span>
        </div>
        <div class="form-row">
          <label>По</label>
          <input type="datetime-local" v-model.lazy="toInput" :disabled="!regions.length" />
          <span class="date-echo">{{ formatRuDateTime(toMs) }}</span>
        </div>
      </div>
    </div>

    <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
    <p v-if="detailError" class="error-text">{{ detailError }}</p>

    <div v-if="dataHealth" class="data-health" :class="{ stale: dataHealth.stale }">
      <span class="data-health-dot" aria-hidden="true"></span>
      <span v-if="dataHealth.stale">Данные не обновлялись {{ dataHealthAge }}</span>
      <span v-else>Данные обновлены {{ dataHealthAge }} назад</span>
      <span class="data-health-sep">·</span>
      <span>данные за период по {{ stationsCovered }} из {{ dataHealth.stationsTotal }} станций</span>
      <template v-if="dataHealth.stationsWithoutData > 0">
        <span class="data-health-sep">·</span>
        <span>{{ dataHealth.stationsWithoutData }} без данных</span>
      </template>
    </div>

    <div class="report-body" :class="{ 'is-loading': showLoadingVeil }" :aria-busy="loading">
      <div v-if="showLoadingVeil" class="loading-veil" role="status" aria-live="polite">
        <span class="loading-bubble">
          <span class="spinner" aria-hidden="true"></span>
          Обновляем данные…
        </span>
      </div>

    <div class="kpi-grid">
      <div class="card kpi">
        <div class="kpi-value">{{ formatPct(summary.overallAvailablePct) }}</div>
        <div class="kpi-label">Общая доступность</div>
        <div class="kpi-sublabel">АИ-92, АИ-95</div>
        <div v-if="availabilityDelta !== null" class="kpi-delta" :class="availabilityDelta >= 0 ? 'good' : 'bad'">
          {{ formatArrow(availabilityDelta) }} {{ formatSignedPct(availabilityDelta) }} к пред. периоду
        </div>
      </div>
      <div class="card kpi">
        <div class="kpi-value">{{ summary.stationCount }}</div>
        <div class="kpi-label">Станций в отчёте</div>
        <div v-if="dataHealth && dataHealth.stationsTotal !== summary.stationCount" class="kpi-sublabel">
          из {{ dataHealth.stationsTotal }} в районе
        </div>
      </div>
      <div class="card kpi">
        <div class="kpi-value">{{ summary.totalOutages }}</div>
        <div class="kpi-label">Отключений за период</div>
        <div v-if="outagesDelta !== null" class="kpi-delta" :class="outagesDelta <= 0 ? 'good' : 'bad'">
          {{ outagesDelta > 0 ? '↑' : outagesDelta < 0 ? '↓' : '=' }} {{ formatSignedCount(outagesDelta) }} к пред. периоду
        </div>
      </div>
      <div class="card kpi">
        <div class="kpi-value">{{ formatMinutes(summary.avgRecoveryMinutes) }}</div>
        <div class="kpi-label">Среднее время восстановления</div>
        <div v-if="outagesProfile && outagesProfile.medianMinutes !== null" class="kpi-sublabel">
          медиана {{ formatMinutes(outagesProfile.medianMinutes) }}
        </div>
        <div v-if="recoveryDelta !== null" class="kpi-delta" :class="recoveryDelta <= 0 ? 'good' : 'bad'">
          {{ recoveryDelta > 0 ? '↑' : recoveryDelta < 0 ? '↓' : '=' }} {{ formatSignedMinutes(recoveryDelta) }} к пред. периоду
        </div>
      </div>
    </div>

    <HourlyVsTypicalCard :region-id="selectedRegionId" :refresh-key="refreshTick" />

    <AvailabilityRecoveryChart
      :trend-buckets="trendBuckets"
      :previous-trend-buckets="previousTrendBuckets"
      :period-from-iso="fromIso"
      :previous-from-iso="prevFromIso"
      :incomplete-note="incompleteNote"
      :recovery-buckets="recoveryTrendBuckets"
      :bucket-hours="bucketHours"
      :direction="forecastDirection"
      :trend-error-message="sectionErrors.trend || sectionErrors.forecast"
      :recovery-error-message="sectionErrors.recoveryTrend"
    />

    <OutagesProfileCard :profile="outagesProfile" :error-message="sectionErrors.outagesProfile" />

    <div class="two-col">
      <div class="card section">
        <div class="section-header">
          <h2>{{ stationsSort === 'best' ? 'Лучшие станции' : 'Худшие станции' }}</h2>
          <div class="sort-toggle">
            <button
              class="btn secondary"
              :class="{ active: stationsSort === 'best' }"
              @click="stationsSort = 'best'"
            >
              Лучшие
            </button>
            <button
              class="btn secondary"
              :class="{ active: stationsSort === 'worst' }"
              @click="stationsSort = 'worst'"
            >
              Худшие
            </button>
          </div>
        </div>
        <p v-if="sectionErrors.stations" class="error-text">{{ sectionErrors.stations }}</p>
        <StationHighlightCards
          :stations="highlightedStations"
          :loading-station-id="detailLoadingId"
          :from="fromIso"
          :to="toIso"
          @select="openStationDetail"
        />
      </div>

      <div class="card section">
        <h2>Доступность по дню недели и часу <span class="hint small">(АИ-92, АИ-95)</span></h2>
        <p v-if="sectionErrors.heatmap" class="error-text">{{ sectionErrors.heatmap }}</p>
        <AvailabilityHeatmap :cells="heatmapCells" />
      </div>
    </div>

    <div class="card section">
      <div class="section-header">
        <h2>Все станции <span class="hint small">({{ stations.length }})</span></h2>
        <button type="button" class="btn secondary" @click="stationsTableOpen = !stationsTableOpen">
          {{ stationsTableOpen ? 'Свернуть ▲' : 'Показать ▼' }}
        </button>
      </div>
      <p v-if="sectionErrors.stations" class="error-text">{{ sectionErrors.stations }}</p>
      <StationsTable
        v-if="stationsTableOpen"
        :stations="stations"
        :loading-station-id="detailLoadingId"
        @select="openStationDetail"
      />
    </div>

    <div class="card section">
      <h2>Картинка отчёта для шаринга</h2>
      <p class="hint">
        Собирает KPI, графики динамики и времени восстановления, топ-3 станции текущей вкладки
        (лучшие/худшие) в одну картинку — удобно переслать в чат вместо ссылки на отчёт.
      </p>

      <template v-if="!cardUrl">
        <button type="button" class="btn secondary" :disabled="cardGenerating" @click="generateReportCard">
          {{ cardGenerating ? 'Генерация...' : '🖼 Сгенерировать картинку' }}
        </button>
      </template>
      <template v-else>
        <img :src="cardUrl" alt="Картинка отчёта" class="card-preview" />
        <div class="card-actions">
          <button type="button" class="btn secondary" @click="resetReportCard">Сгенерировать заново</button>
          <button
            v-if="clipboardSupported"
            type="button"
            class="btn secondary"
            @click="copyReportCardToClipboard"
          >
            {{ copyFeedback === 'ok' ? 'Скопировано ✓' : 'Скопировать в буфер' }}
          </button>
          <button v-if="canShareCard" type="button" class="btn secondary" @click="shareReportCard">
            Поделиться
          </button>
          <a :href="cardUrl" download="report-card.png" class="btn">Скачать</a>
        </div>
        <p v-if="!clipboardSupported" class="hint small">
          Этот браузер не поддерживает копирование картинки в буфер обмена — скачайте файл или
          воспользуйтесь «Поделиться».
        </p>
      </template>
      <p v-if="cardError" class="error-text">{{ cardError }}</p>
    </div>
    </div>

    <StationDetailModal
      v-if="showDetailModal && detailStation"
      :station="detailStation"
      :region-id="selectedRegionId"
      @close="closeDetailModal"
      @changed="loadMetrics"
    />
  </div>
</template>

<style scoped>
.reports-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.report-body {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* While reloading, the previous numbers stay visible but obviously stale:
   dimmed, non-interactive, with a single spinner explaining why. Dimming the
   data instead of blanking it avoids the page jumping around on every period
   switch. */
.report-body.is-loading > *:not(.loading-veil) {
  opacity: 0.4;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

.loading-veil {
  /* Fixed and centred, not anchored to the top of the content: a long report
     scrolled halfway down would otherwise hide the only feedback on screen.
     Rendered inside .report-body purely for the `is-loading` sibling rule,
     but positioned against the viewport. */
  position: fixed;
  inset: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 60;
  pointer-events: none;
}

.loading-bubble {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 12px 20px;
  border-radius: 999px;
  background: #ffffff;
  color: #1e293b;
  font-size: 14px;
  font-weight: 600;
  box-shadow: 0 10px 32px rgba(15, 23, 42, 0.25);
}

.spinner {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid rgba(37, 99, 235, 0.25);
  border-top-color: #2563eb;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

[data-theme='dark'] .loading-bubble {
  background: #1e293b;
  color: #e2e8f0;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5);
}

[data-theme='dark'] .spinner {
  border-color: rgba(96, 165, 250, 0.3);
  border-top-color: #60a5fa;
}

.data-health {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: #64748b;
  margin-top: -8px;
}

.data-health-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #16a34a;
  flex: 0 0 auto;
}

.data-health.stale {
  color: #b45309;
}

.data-health.stale .data-health-dot {
  background: #f59e0b;
}

.data-health-sep {
  color: #cbd5e1;
}

[data-theme='dark'] .report-body {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* While reloading, the previous numbers stay visible but obviously stale:
   dimmed, non-interactive, with a single spinner explaining why. Dimming the
   data instead of blanking it avoids the page jumping around on every period
   switch. */
.report-body.is-loading > *:not(.loading-veil) {
  opacity: 0.4;
  pointer-events: none;
  transition: opacity 0.15s ease;
}

.loading-veil {
  /* Fixed and centred, not anchored to the top of the content: a long report
     scrolled halfway down would otherwise hide the only feedback on screen.
     Rendered inside .report-body purely for the `is-loading` sibling rule,
     but positioned against the viewport. */
  position: fixed;
  inset: 0;
  display: flex;
  justify-content: center;
  align-items: center;
  z-index: 60;
  pointer-events: none;
}

.loading-bubble {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 12px 20px;
  border-radius: 999px;
  background: #ffffff;
  color: #1e293b;
  font-size: 14px;
  font-weight: 600;
  box-shadow: 0 10px 32px rgba(15, 23, 42, 0.25);
}

.spinner {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid rgba(37, 99, 235, 0.25);
  border-top-color: #2563eb;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

[data-theme='dark'] .loading-bubble {
  background: #1e293b;
  color: #e2e8f0;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5);
}

[data-theme='dark'] .spinner {
  border-color: rgba(96, 165, 250, 0.3);
  border-top-color: #60a5fa;
}

.data-health {
  color: #64748b;
}

[data-theme='dark'] .data-health.stale {
  color: #fbbf24;
}

.page-header h1 {
  font-size: 20px;
  margin: 0;
}

.controls {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.region-select select {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid #ccd2d9;
  min-width: 200px;
}

.presets {
  display: flex;
  gap: 6px;
}

.quick-presets {
  display: flex;
  gap: 6px;
}

.quick-presets .btn.active {
  background: #dbeafe;
  color: #1d4ed8;
}

[data-theme='dark'] .quick-presets .btn.active {
  background: #1e3a8a;
  color: #bfdbfe;
}

.date-range {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  width: 100%;
}

.period-select select {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid #ccd2d9;
  min-width: 190px;
}

/* Same active-state look as .sort-toggle .btn.active below - one visual
   language for "this button reflects the current state" across the page. */
.presets .btn.active {
  background: #dbeafe;
  color: #1d4ed8;
}

.date-echo {
  font-size: 12px;
  color: #667;
}

[data-theme='dark'] .date-echo {
  color: #94a3b8;
}

.kpi-delta {
  font-size: 12px;
  font-weight: 600;
  margin-top: 6px;
}

.kpi-delta.good {
  color: #16a34a;
}

.kpi-delta.bad {
  color: #dc2626;
}

[data-theme='dark'] .kpi-delta.good {
  color: #4ade80;
}

[data-theme='dark'] .kpi-delta.bad {
  color: #f87171;
}

/* .kpi-grid/.kpi/.kpi-value/.kpi-label moved to main.css - shared with the
   map page's current-state summary. */

.section h2 {
  font-size: 16px;
  margin-top: 0;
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

.sort-toggle {
  display: flex;
  gap: 6px;
}

.sort-toggle .btn.active {
  background: #dbeafe;
  color: #1d4ed8;
}

.hint.small {
  font-size: 12px;
}

.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

/* Grid items default to min-width: auto, which refuses to shrink narrower
   than their content's intrinsic size - without this, the wider of the two
   cards (station cards with ribbons, or the 24-hour-wide heatmap) would drag
   the whole page into horizontal scroll on a narrow viewport instead of each
   card's own overflow handling taking over. */
.two-col > * {
  min-width: 0;
}

@media (max-width: 900px) {
  .two-col {
    grid-template-columns: 1fr;
  }
}

/* Site dark theme (store/theme.js) - this file's own .region-select border
   and .sort-toggle active state otherwise tie in specificity with
   main.css's generic dark rules and can win on source order alone. */
[data-theme='dark'] .region-select select {
  background: #1e293b;
  color: #e2e8f0;
  border-color: #334155;
}

[data-theme='dark'] .sort-toggle .btn.active,
[data-theme='dark'] .presets .btn.active {
  background: #1e3a5f;
  color: #93c5fd;
}
</style>
