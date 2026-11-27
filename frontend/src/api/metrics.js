import http from './http';

export const metricsApi = {
  trend: (regionId, { from, to, axisTo, bucketHours } = {}) =>
    http
      .get(`/regions/${regionId}/metrics/trend`, { params: { from, to, axisTo, bucketHours } })
      .then((r) => r.data),
  stations: (regionId, { from, to } = {}) =>
    http.get(`/regions/${regionId}/metrics/stations`, { params: { from, to } }).then((r) => r.data),
  heatmap: (regionId, { from, to, tz } = {}) =>
    http.get(`/regions/${regionId}/metrics/heatmap`, { params: { from, to, tz } }).then((r) => r.data),
  hourlyVsTypical: (regionId, { fuelType, days, tz } = {}) =>
    http
      .get(`/regions/${regionId}/metrics/hourly-vs-typical`, { params: { fuelType, days, tz } })
      .then((r) => r.data),
  outagesProfile: (regionId, { from, to, tz } = {}) =>
    http.get(`/regions/${regionId}/metrics/outages-profile`, { params: { from, to, tz } }).then((r) => r.data),
  dataHealth: (regionId, { from, to } = {}) =>
    http.get(`/regions/${regionId}/metrics/data-health`, { params: { from, to } }).then((r) => r.data),
  recoveryTrend: (regionId, { from, to, axisTo, bucketHours } = {}) =>
    http
      .get(`/regions/${regionId}/metrics/recovery-trend`, { params: { from, to, axisTo, bucketHours } })
      .then((r) => r.data),
  trendForecast: (regionId, { from, to, bucketHours, bucketsAhead } = {}) =>
    http
      .get(`/regions/${regionId}/metrics/trend-forecast`, {
        params: { from, to, bucketHours, bucketsAhead },
      })
      .then((r) => r.data),
};
