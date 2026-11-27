const asyncHandler = require('../utils/asyncHandler');
const { HttpError } = require('../middleware/errorHandler');
const parseObjectIdParam = require('../utils/parseObjectIdParam');
const metricsService = require('../services/metricsService');
const { getRegionTrendForecast } = require('../services/forecastService');
const { parseRange: parseRangeShared, MAX_SAFE_RANGE_MS } = require('../utils/dateRange');

const DEFAULT_RANGE_MS = 7 * 24 * 60 * 60 * 1000;
// A wide-open range forces the metrics queries to scan and, for
// getStationMetrics, materialize every raw snapshot in the window in
// memory - unbounded on a low-memory host. See MAX_SAFE_RANGE_MS's own doc
// comment for the incident that set this value.
const MAX_RANGE_MS = MAX_SAFE_RANGE_MS;

function parseRange(query) {
  return parseRangeShared(query, { defaultRangeMs: DEFAULT_RANGE_MS, maxRangeMs: MAX_RANGE_MS });
}

// Optional end of the chart's x-axis, separate from the data range: a
// calendar period that hasn't finished ("Сегодня") still draws its full
// width, with the remaining time empty.
function parseAxisTo(query) {
  if (query.axisTo === undefined) return null;
  const parsed = new Date(query.axisTo);
  if (Number.isNaN(parsed.getTime())) throw new HttpError(400, 'Invalid "axisTo" timestamp');
  return parsed;
}

function parseBucketHours(query) {
  if (query.bucketHours === undefined) return 24;
  const hours = Number(query.bucketHours);
  if (!Number.isInteger(hours) || hours < 1 || hours > 24 * 31) {
    throw new HttpError(400, 'bucketHours must be an integer between 1 and 744');
  }
  return hours;
}

// Matches metricsService.js's own METRICS_CACHE_TTL_MS (5 min, the same
// value its in-process memoizeAsync caching already uses) - lets a browser
// or any intermediary cache skip the round-trip entirely within that
// window, on top of the server-side cache already saving the Mongo work.
const METRICS_MAX_AGE = 'public, max-age=300';

const getTrend = asyncHandler(async (req, res) => {
  const regionId = parseObjectIdParam(req, 'id');
  const { from, to } = parseRange(req.query);
  const bucketHours = parseBucketHours(req.query);
  const tz = req.query.tz || undefined;
  const axisTo = parseAxisTo(req.query);
  const buckets = await metricsService.getAvailabilityTrend(regionId, { from, to, axisTo, bucketHours, tz });
  res.set('Cache-Control', METRICS_MAX_AGE);
  res.json({ from, to, bucketHours, buckets });
});

const getStations = asyncHandler(async (req, res) => {
  const regionId = parseObjectIdParam(req, 'id');
  const { from, to } = parseRange(req.query);
  const stations = await metricsService.getStationMetrics(regionId, { from, to });
  res.set('Cache-Control', METRICS_MAX_AGE);
  res.json({ from, to, stations });
});

const getHeatmap = asyncHandler(async (req, res) => {
  const regionId = parseObjectIdParam(req, 'id');
  const { from, to } = parseRange(req.query);
  const tz = req.query.tz || undefined;
  const cells = await metricsService.getHeatmap(regionId, { from, to, tz });
  res.set('Cache-Control', METRICS_MAX_AGE);
  res.json({ from, to, cells });
});

const getRecoveryTrend = asyncHandler(async (req, res) => {
  const regionId = parseObjectIdParam(req, 'id');
  const { from, to } = parseRange(req.query);
  const bucketHours = parseBucketHours(req.query);
  const axisTo = parseAxisTo(req.query);
  const buckets = await metricsService.getRecoveryTrend(regionId, { from, to, axisTo, bucketHours });
  res.set('Cache-Control', METRICS_MAX_AGE);
  res.json({ from, to, bucketHours, buckets });
});

const getHourlyVsTypical = asyncHandler(async (req, res) => {
  const regionId = parseObjectIdParam(req, 'id');
  const tz = req.query.tz || undefined;
  const fuelType = ['92', '95'].includes(req.query.fuelType) ? req.query.fuelType : 'all';
  const days = req.query.days === undefined ? undefined : Number(req.query.days);
  if (days !== undefined && (!Number.isInteger(days) || days < 1 || days > 30)) {
    throw new HttpError(400, 'days must be an integer between 1 and 30');
  }
  const result = await metricsService.getHourlyVsTypical(regionId, { fuelType, days, tz });
  res.set('Cache-Control', METRICS_MAX_AGE);
  res.json(result);
});

const getOutagesProfile = asyncHandler(async (req, res) => {
  const regionId = parseObjectIdParam(req, 'id');
  const { from, to } = parseRange(req.query);
  const tz = req.query.tz || undefined;
  const result = await metricsService.getOutagesProfile(regionId, { from, to, tz });
  res.set('Cache-Control', METRICS_MAX_AGE);
  res.json({ from, to, ...result });
});

const getDataHealth = asyncHandler(async (req, res) => {
  const regionId = parseObjectIdParam(req, 'id');
  const { from, to } = parseRange(req.query);
  const result = await metricsService.getDataHealth(regionId, { from, to });
  // Short, matching the service's own 60s cache - this one is about how fresh
  // the data is, so the usual 5 minutes would report a stale age as current.
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ from, to, ...result });
});

const getTrendForecast = asyncHandler(async (req, res) => {  const regionId = parseObjectIdParam(req, 'id');
  const { from, to } = parseRange(req.query);
  const bucketHours = parseBucketHours(req.query);
  const tz = req.query.tz || undefined;

  // Undefined (no explicit query param) lets getRegionTrendForecast scale
  // the forecast horizon to the period's own history length instead of
  // always drawing a fixed 6 buckets - on a short default period those 6
  // buckets ended up as roughly half the chart's width (see its own doc
  // comment). An explicit ?bucketsAhead= still overrides for callers that
  // want a fixed horizon regardless of period length.
  const bucketsAhead =
    req.query.bucketsAhead !== undefined
      ? Math.min(Math.max(Number(req.query.bucketsAhead) || 6, 1), 30)
      : undefined;

  const result = await getRegionTrendForecast(regionId, { from, to, bucketHours, bucketsAhead, tz });
  res.set('Cache-Control', METRICS_MAX_AGE);
  res.json({ from, to, bucketHours, ...result });
});

module.exports = {
  getTrend,
  getStations,
  getHeatmap,
  getHourlyVsTypical,
  getOutagesProfile,
  getDataHealth,
  getRecoveryTrend,
  getTrendForecast,
};
